import { useEffect } from "react";

import { ArtifactViewer } from "@/components/artifact-viewer.tsx";

/**
 * An Artifact full screen, for the `#/s/<id>/artifact/<artifactId>[/r<n>]` route: the same viewer as
 * the Dock pane, with the comments beside the document rather than under it. Laid over the app, so
 * the Agent Session behind it keeps its place, and Escape closes it.
 */
export function ArtifactFullView({
  sessionId,
  artifactId,
  revision,
  onRevision,
  onClose,
}: {
  sessionId: string;
  artifactId: string;
  revision: number | undefined;
  onRevision: (revision: number | undefined) => void;
  onClose: () => void;
}) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div role="dialog" aria-modal="true" aria-label="Artifact" className="fixed inset-0 z-40 flex flex-col bg-background">
      <ArtifactViewer
        key={artifactId}
        sessionId={sessionId}
        artifactId={artifactId}
        revision={revision}
        layout="side"
        onRevision={onRevision}
        onClose={onClose}
      />
    </div>
  );
}
