import { cssPath, locateTextAnchor, nearestId, textAnchorAt, textSnippet } from "./artifact-anchors.ts";

/**
 * The bridge between an Artifact's sandboxed frame and the viewer around it (ADR 0051).
 *
 * The Session Host puts this script into every document it renders, straight after the CSP. It is
 * the only part of the frame Flow wrote. It speaks to the parent only with `postMessage`, and only
 * with messages carrying this render's nonce; the parent checks in turn that a message came from
 * the frame's own window. Everything it is told to show — anchors, the comments appendix — it builds
 * with `textContent`, never as HTML.
 *
 * Messages, all `{ flow: "artifact", nonce, type, ... }`:
 * - to the parent: `ready`; `press` on every pointer press, so the parent can close its popovers; `select` with a text anchor when a selection ends; `element` with an
 *   element anchor on Alt-click or a click in element mode; `located` with the ids of anchors it
 *   could not find (`missing`) and of anchors found only by the id they fell back on (`changed`); `rects` (`[{ id, top, left, width, height }]`) with where each located anchor is
 *   in the frame's viewport, and the target picked last under the id `""`, sent again on scroll and
 *   resize.
 * - from the parent: `anchors` (`[{ id, anchor }]`, replacing every anchor), `mode` (`{ element }`),
 *   `hover` (`{ ids }`, the anchors to outline), `unpick`, and `print`
 *   (`{ appendix?: [{ label, anchor?, comments }] }`).
 *
 * The anchor helpers are pasted in from `artifact-anchors.ts` by their source text, which is why
 * they are self-contained; the rest is plain ES2020 written here as a string, so what runs in the
 * frame is exactly what this file says.
 */
export function artifactBridgeScript(nonce: string): string {
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(nonce)) throw new Error("Invalid bridge nonce");
  return `(function () {
"use strict";
var NONCE = ${JSON.stringify(nonce)};
var textAnchorAt = ${textAnchorAt.toString()};
var locateTextAnchor = ${locateTextAnchor.toString()};
var cssPath = ${cssPath.toString()};
var nearestId = ${nearestId.toString()};
var textSnippet = ${textSnippet.toString()};
${BRIDGE_BODY}
})();`;
}

const BRIDGE_BODY = String.raw`
var parentWindow = window.parent;
var elementMode = false;
var current = [];
var targets = {};
var picked = null;
var hovered = null;
var outlined = [];
function post(message) {
  message.flow = "artifact";
  message.nonce = NONCE;
  try { parentWindow.postMessage(message, "*"); } catch (error) { /* the viewer went away */ }
}
function skipped(node) {
  for (var el = node.parentElement; el; el = el.parentElement) {
    var tag = el.tagName;
    if (tag === "SCRIPT" || tag === "STYLE" || tag === "NOSCRIPT" || tag === "TEMPLATE") return true;
    if (el.hasAttribute && el.hasAttribute("data-flow-appendix")) return true;
  }
  return false;
}
function textNodes() {
  var nodes = [];
  if (!document.body) return { nodes: nodes, text: "" };
  var walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  var text = "";
  for (var node = walker.nextNode(); node; node = walker.nextNode()) {
    if (skipped(node)) continue;
    nodes.push({ node: node, start: text.length });
    text += node.data;
  }
  return { nodes: nodes, text: text };
}
function offsetOf(index, container, offset) {
  if (container.nodeType !== 3) {
    var child = container.childNodes[offset];
    if (!child) {
      var after = 0;
      for (var i = 0; i < index.nodes.length; i++) {
        var item = index.nodes[i];
        if (container.contains(item.node)) after = item.start + item.node.data.length;
      }
      return after;
    }
    for (var j = 0; j < index.nodes.length; j++) {
      var entry = index.nodes[j];
      if (child === entry.node || child.contains(entry.node)) return entry.start;
      if (child.compareDocumentPosition(entry.node) & Node.DOCUMENT_POSITION_FOLLOWING) return entry.start;
    }
    return index.text.length;
  }
  for (var k = 0; k < index.nodes.length; k++) {
    if (index.nodes[k].node === container) return index.nodes[k].start + offset;
  }
  return -1;
}
function reportSelection() {
  var selection = window.getSelection();
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return;
  var range = selection.getRangeAt(0);
  var index = textNodes();
  var start = offsetOf(index, range.startContainer, range.startOffset);
  var end = offsetOf(index, range.endContainer, range.endOffset);
  if (start < 0 || end <= start) return;
  var anchor = textAnchorAt(index.text, start, end, 32);
  if (anchor.quote.trim() === "") return;
  if (anchor.quote.length > 2000) anchor.quote = anchor.quote.slice(0, 2000);
  anchor.kind = "text";
  var common = range.commonAncestorContainer;
  var within = nearestId(common.nodeType === 1 ? common : common.parentElement);
  if (within) anchor.within = within;
  unpick();
  picked = range.cloneRange();
  post({ type: "select", anchor: anchor });
  scheduleRects();
}
document.addEventListener("pointerdown", function () { post({ type: "press" }); }, true);
document.addEventListener("mouseup", function () { setTimeout(reportSelection, 0); });
function pickable(target) {
  return target.closest("mark[data-flow-anchor]") ? target.parentElement || target : target;
}
function setHovered(element) {
  if (hovered) hovered.removeAttribute("data-flow-hover");
  hovered = element;
  if (hovered) hovered.setAttribute("data-flow-hover", "");
}
document.addEventListener("mouseover", function (event) {
  if (elementMode && event.target instanceof Element) setHovered(pickable(event.target));
}, true);
document.addEventListener("mouseout", function (event) { if (!event.relatedTarget) setHovered(null); }, true);
function unpick() {
  if (picked && picked.removeAttribute) picked.removeAttribute("data-flow-picked");
  picked = null;
}
document.addEventListener("keyup", function (event) { if (event.shiftKey || event.key === "Shift") reportSelection(); });
document.addEventListener("click", function (event) {
  var target = event.target;
  if (!(target instanceof Element)) return;
  if (!(event.altKey || elementMode)) return;
  event.preventDefault();
  event.stopPropagation();
  // A selection left over from before would otherwise be reported after this click, by the mouseup
  // that preceded it, and replace the element the reader just chose.
  var leftover = window.getSelection();
  if (leftover) leftover.removeAllRanges();
  var element = pickable(target);
  unpick();
  picked = element;
  element.setAttribute("data-flow-picked", "");
  var selector = cssPath(element);
  var anchor = { kind: "element", selector: selector.slice(0, 1000) };
  var snippet = textSnippet(element.textContent || "");
  if (snippet) anchor.text = snippet;
  post({ type: "element", anchor: anchor });
  scheduleRects();
}, true);
function unwrap() {
  var marks = document.querySelectorAll("mark[data-flow-anchor]");
  for (var i = 0; i < marks.length; i++) {
    var mark = marks[i];
    var parent = mark.parentNode;
    if (!parent) continue;
    while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
    parent.removeChild(mark);
    parent.normalize();
  }
  var outlined = document.querySelectorAll("[data-flow-anchor-element]");
  for (var j = 0; j < outlined.length; j++) outlined[j].removeAttribute("data-flow-anchor-element");
}
function wrapRange(id, start, end) {
  var index = textNodes();
  for (var i = 0; i < index.nodes.length; i++) {
    var item = index.nodes[i];
    var from = Math.max(start, item.start);
    var to = Math.min(end, item.start + item.node.data.length);
    if (from >= to) continue;
    var node = item.node;
    if (to - item.start < node.data.length) node.splitText(to - item.start);
    if (from - item.start > 0) node = node.splitText(from - item.start);
    if (!node.parentNode) continue;
    var mark = document.createElement("mark");
    mark.setAttribute("data-flow-anchor", id);
    targets[id].push(mark);
    node.parentNode.insertBefore(mark, node);
    mark.appendChild(node);
    index = textNodes();
    i = -1;
    start = to;
    if (start >= end) break;
  }
}
function markElement(id, element) {
  element.setAttribute("data-flow-anchor-element", id);
  targets[id].push(element);
}
function locate(id, anchor) {
  if (!anchor) return "found";
  targets[id] = [];
  var fallback = null;
  if (anchor.kind === "text") {
    var found = locateTextAnchor(textNodes().text, anchor);
    if (found) {
      wrapRange(id, found.start, found.end);
      return "found";
    }
    fallback = anchor.within;
  } else if (anchor.kind === "element") {
    var element = null;
    try { element = document.querySelector(anchor.selector); } catch (error) { element = null; }
    var wanted = anchor.text ? textSnippet(anchor.text, 40) : "";
    if (element && (!wanted || textSnippet(element.textContent || "").indexOf(wanted) !== -1)) {
      markElement(id, element);
      return "found";
    }
    var at = wanted ? locateTextAnchor(textNodes().text, { quote: wanted, prefix: "", suffix: "" }) : undefined;
    if (at) {
      wrapRange(id, at.start, at.end);
      return "found";
    }
    var leading = /^#([A-Za-z][\w-]*)/.exec(anchor.selector);
    fallback = leading && leading[1];
  }
  var scope = fallback ? document.getElementById(fallback) : null;
  if (!scope) return "missing";
  markElement(id, scope);
  return "changed";
}
function show(anchors) {
  current = anchors || [];
  unwrap();
  targets = {};
  outlined = [];
  var missing = [];
  var changed = [];
  for (var i = 0; i < current.length; i++) {
    var result = locate(current[i].id, current[i].anchor);
    if (result === "missing") missing.push(current[i].id);
    else if (result === "changed") changed.push(current[i].id);
  }
  post({ type: "located", missing: missing, changed: changed });
  scheduleRects();
}
function outline(ids) {
  for (var i = 0; i < outlined.length; i++) outlined[i].removeAttribute("data-flow-anchor-hover");
  outlined = [];
  for (var j = 0; j < (ids || []).length; j++) {
    var list = targets[ids[j]] || [];
    for (var k = 0; k < list.length; k++) {
      list[k].setAttribute("data-flow-anchor-hover", "");
      outlined.push(list[k]);
    }
  }
}
function boxOf(list) {
  var top = Infinity, left = Infinity, right = -Infinity, bottom = -Infinity;
  for (var i = 0; i < list.length; i++) {
    var boxes = list[i].getClientRects();
    for (var j = 0; j < boxes.length; j++) {
      var box = boxes[j];
      if (box.width === 0 && box.height === 0) continue;
      top = Math.min(top, box.top);
      left = Math.min(left, box.left);
      right = Math.max(right, box.right);
      bottom = Math.max(bottom, box.bottom);
    }
  }
  return top === Infinity ? null : { top: top, left: left, width: right - left, height: bottom - top };
}
function postRects() {
  var rects = [];
  for (var id in targets) {
    var box = boxOf(targets[id]);
    if (box) { box.id = id; rects.push(box); }
  }
  var pickedBox = picked ? boxOf([picked]) : null;
  if (pickedBox) { pickedBox.id = ""; rects.push(pickedBox); }
  post({ type: "rects", rects: rects });
}
var rectsQueued = false;
function scheduleRects() {
  if (rectsQueued) return;
  rectsQueued = true;
  requestAnimationFrame(function () { rectsQueued = false; postRects(); });
}
document.addEventListener("scroll", scheduleRects, true);
window.addEventListener("resize", scheduleRects);
if (typeof ResizeObserver === "function") new ResizeObserver(scheduleRects).observe(document.documentElement);
function appendix(entries) {
  var old = document.querySelector("[data-flow-appendix]");
  if (old && old.parentNode) old.parentNode.removeChild(old);
  if (!entries || entries.length === 0) return;
  var section = document.createElement("section");
  section.setAttribute("data-flow-appendix", "");
  var heading = document.createElement("h2");
  heading.textContent = "Comments";
  section.appendChild(heading);
  for (var i = 0; i < entries.length; i++) {
    var entry = entries[i];
    var block = document.createElement("div");
    block.className = "flow-appendix-thread";
    var title = document.createElement("p");
    title.className = "flow-appendix-anchor";
    title.textContent = String(entry.label || "");
    block.appendChild(title);
    var comments = entry.comments || [];
    for (var j = 0; j < comments.length; j++) {
      var line = document.createElement("p");
      var who = document.createElement("strong");
      who.textContent = (comments[j].author === "agent" ? "Agent" : "You") + ": ";
      line.appendChild(who);
      line.appendChild(document.createTextNode(String(comments[j].body || "")));
      block.appendChild(line);
    }
    section.appendChild(block);
  }
  document.body.appendChild(section);
}
var style = document.createElement("style");
style.textContent = [
  "mark[data-flow-anchor]{background:none;color:inherit;border-radius:2px}",
  "[data-flow-hover],[data-flow-anchor-hover],[data-flow-picked]{outline:1px solid rgba(59,130,246,.7);outline-offset:2px}",
  "html.flow-element-mode *{cursor:crosshair!important}",
  "[data-flow-appendix]{display:none}",
  "@media print{[data-flow-appendix]{display:block;break-before:page;font:12px/1.5 system-ui,sans-serif}",
  "[data-flow-hover],[data-flow-anchor-hover],[data-flow-picked]{outline:none}",
  "html.flow-print-comments mark[data-flow-anchor]{background:rgba(250,204,21,.45)}",
  "html.flow-print-comments [data-flow-anchor-element]{outline:2px solid rgba(250,204,21,.9);outline-offset:2px}",
  ".flow-appendix-thread{break-inside:avoid;margin:0 0 12px}.flow-appendix-anchor{color:#555;font-style:italic}",
  "figure,table,canvas,img,svg,pre{break-inside:avoid}}",
].join("\n");
function ready() {
  (document.head || document.documentElement).appendChild(style);
  post({ type: "ready" });
}
window.addEventListener("message", function (event) {
  if (event.source !== parentWindow) return;
  var data = event.data;
  if (!data || data.flow !== "artifact" || data.nonce !== NONCE) return;
  if (data.type === "anchors") show(data.anchors);
  else if (data.type === "mode") {
    elementMode = !!data.element;
    document.documentElement.classList.toggle("flow-element-mode", elementMode);
    if (!elementMode) setHovered(null);
  } else if (data.type === "hover") outline(data.ids);
  else if (data.type === "unpick") { unpick(); scheduleRects(); }
  else if (data.type === "print") {
    appendix(data.appendix);
    document.documentElement.classList.toggle("flow-print-comments", !!(data.appendix && data.appendix.length));
    setTimeout(function () { window.print(); }, 50);
  }
});
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", ready);
else ready();
`;
