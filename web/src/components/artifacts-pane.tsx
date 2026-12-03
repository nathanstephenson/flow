import { useArtifactList } from "@/artifacts.ts";
import { ArtifactListRow, ArtifactViewer } from "@/components/artifact-viewer.tsx";

/**
 * The Artifacts of one Agent Session, as the body of a Dock tab: a list, and one Artifact's viewer.
 *
 * Like the Subagents pane, drilling in replaces the list and the selection lives in the tab's own
 * content, so it survives a reload.
 */
export function ArtifactsPane({
  sessionId,
  artifactId,
  revision,
  onSelect,
  onFull,
}: {
  sessionId: string;
  artifactId: string | undefined;
  revision: number | undefined;
  onSelect: (artifactId: string | undefined, revision?: number) => void;
  onFull: (artifactId: string, revision?: number) => void;
}) {
  const { artifacts, error } = useArtifactList(sessionId);

  if (artifactId !== undefined) {
    return (
      <ArtifactViewer
        key={artifactId}
        sessionId={sessionId}
        artifactId={artifactId}
        revision={revision}
        layout="stacked"
        onRevision={(next) => onSelect(artifactId, next)}
        onBack={() => onSelect(undefined)}
        onFull={() => onFull(artifactId, revision)}
      />
    );
  }

  if (error) return <p className="p-4 text-sm text-destructive">{error}</p>;
  if (artifacts === undefined) return <div className="min-h-0 flex-1" />;
  if (artifacts.length === 0) {
    return (
      <p className="flex min-h-0 items-center justify-center p-4 text-center text-sm text-muted-foreground">
        No Artifacts yet. They appear here when the agent shows you an HTML document.
      </p>
    );
  }
  return (
    <div className="min-h-0 flex-1 overflow-auto p-2">
      <ul className="flex flex-col gap-1">
        {artifacts.map((artifact) => (
          <ArtifactListRow key={artifact.artifactId} artifact={artifact} onOpen={() => onSelect(artifact.artifactId)} />
        ))}
      </ul>
    </div>
  );
}
