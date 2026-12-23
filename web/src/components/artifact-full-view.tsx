import { ArtifactViewer } from "@/components/artifact-viewer.tsx";

/**
 * An Artifact in full view, for the `#/s/<id>/artifact/<artifactId>[/r<n>]` route: the same viewer as
 * the Dock pane, with the comments beside the document rather than under it. Laid over the
 * Agent Session, which keeps its place behind it, and never over the rail. Escape closes it.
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
  return (
    <div role="region" aria-label="Artifact" className="absolute inset-0 z-40 flex flex-col bg-background">
      <ArtifactViewer
        key={artifactId}
        sessionId={sessionId}
        artifactId={artifactId}
        revision={revision}
        onRevision={onRevision}
        onClose={onClose}
      />
    </div>
  );
}
