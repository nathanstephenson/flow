import { createContext, useContext } from "react";

/**
 * Where an Artifact card sends a reader: the Artifacts Dock pane, or the full-screen view.
 *
 * A context for the reason `subagent-open.tsx` gives: `TranscriptEntryProps` is fixed by contract so
 * that `memo` holds, and only the pane knows where the Docks and the route are. Undefined leaves the
 * card without its buttons rather than offering a click that goes nowhere.
 */
export type OpenArtifact = {
  inDock: (artifactId: string, revision?: number) => void;
  full: (artifactId: string, revision?: number) => void;
};

const ArtifactOpenContext = createContext<OpenArtifact | undefined>(undefined);

export const ArtifactOpenProvider = ArtifactOpenContext.Provider;

export function useOpenArtifact(): OpenArtifact | undefined {
  return useContext(ArtifactOpenContext);
}
