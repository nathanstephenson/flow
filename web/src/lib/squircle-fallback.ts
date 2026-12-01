const ROUNDED = '[class*="rounded"]:not(.corner-round)';

export function clampRadii(radii: number[], width: number, height: number, scale: number) {
  const [topLeft = 0, topRight = 0, bottomRight = 0, bottomLeft = 0] = radii;
  const factor = Math.min(
    1,
    (width * scale) / (topLeft + topRight),
    (width * scale) / (bottomLeft + bottomRight),
    (height * scale) / (topLeft + bottomLeft),
    (height * scale) / (topRight + bottomRight),
  );
  return factor < 1 ? radii.map((radius) => radius * factor) : undefined;
}

export function installSquircleFallback(root: HTMLElement) {
  const radii = new WeakMap<Element, number[]>();

  const resize = new ResizeObserver((entries) => {
    const scale = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--radius-scale"));
    for (const { target, borderBoxSize: [box] } of entries) {
      const clamped = clampRadii(radii.get(target)!, box!.inlineSize, box!.blockSize, scale);
      const { style } = target as HTMLElement;
      if (clamped) style.borderRadius = clamped.map((radius) => `${radius}px`).join(" ");
      else style.removeProperty("border-radius");
    }
  });

  const track = (element: HTMLElement) => {
    element.style.removeProperty("border-radius");
    const style = getComputedStyle(element);
    radii.set(element, [style.borderTopLeftRadius, style.borderTopRightRadius,
      style.borderBottomRightRadius, style.borderBottomLeftRadius].map(parseFloat));
    resize.unobserve(element);
    resize.observe(element);
  };

  const untrack = (element: Element) => {
    resize.unobserve(element);
    radii.delete(element);
  };

  const each = (node: Node, visit: (element: HTMLElement) => void) => {
    if (!(node instanceof HTMLElement)) return;
    if (node.matches(ROUNDED)) visit(node);
    node.querySelectorAll<HTMLElement>(ROUNDED).forEach(visit);
  };

  new MutationObserver((records) => {
    for (const record of records) {
      record.removedNodes.forEach((node) => each(node, untrack));
      record.addedNodes.forEach((node) => each(node, track));
      const target = record.target;
      if (record.type !== "attributes" || !(target instanceof HTMLElement)) continue;
      if (target.matches(ROUNDED)) track(target);
      else if (radii.has(target)) {
        untrack(target);
        target.style.removeProperty("border-radius");
      }
    }
  }).observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });

  each(root, track);
}
