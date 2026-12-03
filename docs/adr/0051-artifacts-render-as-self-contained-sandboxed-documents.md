# Artifacts render as self-contained sandboxed documents

Builds on ADR 0014 and ADR 0037. Keeps the rule of ADR 0012.

An Artifact is HTML that the agent wrote, and the human wants to use it: scripts must run so that a
toggle or a chart works. The same HTML is untrusted. It must not read Flow's cookie, call `/api`,
fetch anything from the network or move the window that Flow runs in.

The Session Host copies the HTML, and every asset it references by a relative path inside the
Scope, when `show_artifact` is called (the realpath and inside-Scope checks of the Shown Image). It
stores them under `artifacts/<artifactId>/r<n>/` beside the Presentation Transcript. When a client
asks for a revision, the host builds **one self-contained document**:

- a Content-Security-Policy `<meta>` is the very first thing in the document. It allows only inline
  and `data:` scripts, styles, images, fonts and media, and sets `connect-src`, `form-action`,
  `base-uri` and `frame-src` to nothing. Any CSP the agent wrote can only add restrictions;
- every stored asset is inlined as a `data:` URI in the place of its original reference;
- a small bridge script is added for the comment anchors, highlighting and printing.

The document route answers with `text/plain`, `nosniff` and `no-store`, so it is never a top-level
page of the Flow origin. The client fetches it with its cookie and shows it with
`<iframe sandbox="allow-scripts allow-modals" srcdoc>`. Without `allow-same-origin` the frame has an
opaque origin, so it has no cookie and no access to the parent; without `allow-popups` and
`allow-top-navigation` it cannot open or move windows. The bridge talks to the parent only with
`postMessage`, and the parent accepts a message only from that frame's window with that render's
nonce.

The comments are not in the Presentation Transcript. They change (a reply, a resolve, a delete), and
the transcript is append-only (ADR 0001). They are kept in `comments.json` beside the Artifact,
written atomically, and changes are sent on a separate event stream for that Agent Session.

## Why inline everything

The auth cookie is `SameSite=Strict`. A frame with an opaque origin is cross-site, so the browser
would not send the cookie with a request for an asset, and an asset URL would need its own
credentials. Inlining makes the document need no further request. It adds no new URL that works
without the cookie.

## Considered options

- **Capability URLs for assets** (a long random token in the path). They work without the cookie,
  but each one is a credential that can leak through history, logs or the Referer header, and they
  add unauthenticated routes.
- **No scripts.** Safe, but the human could not use an interactive chart or toggle, which is the
  point of an Artifact.
- **An allowlist of CDNs.** Agent HTML often loads libraries from a CDN. But any allowed host can
  receive data in a query string, and a frame that can fetch can send data out. The agent writes the
  library into the Scope instead.
- **A server-side PDF** with a headless browser. A large dependency for something that Print → Save
  as PDF in the browser does with the same rendering the human saw.

## Accepted risk

CSP cannot stop a sandboxed frame from navigating **itself** (`location = "https://…?data"`). The
frame holds only what the agent wrote and has no access to Flow's cookie or API, so what it could
send out is what the agent could already send. The parent also resets the frame when it loads a
second time.

The asset scanner reads attributes and CSS `url()` with simple patterns. A reference it misses is not
inlined and does not load under the CSP, so a miss is a broken image, not a leak. The tool reports
references it skipped.

## Amendment: the Artifact Kit

An Artifact that contains `<meta name="flow-kit">` gets the Artifact Kit as one more inline script
after the bridge. The kit holds the Tailwind browser compiler, Flow's theme and font, React, htm and
Flow's UI components. It is built into `web/dist/artifact-kit/kit.js`, so it reaches the host
through the web asset manifest in every run mode. It needs no network, `eval` or workers, so the CSP
does not change. Tailwind compiles in the page because the host does not ship the Tailwind compiler
and class names can come from scripts. The kit is opt-in because Tailwind's reset changes the look
of HTML that the agent styled by hand. Like the bridge, the kit is not counted in the size caps.
