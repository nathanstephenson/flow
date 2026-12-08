export const DIFF_EXCERPT_INSTRUCTIONS = [
  "To show a diff to the human, do not copy diff text. Write an empty fence that names the file and a range of line numbers in the new file (old file for a deleted file):",
  "```flow-diff path=src/example.ts lines=40-72",
  "```",
  "Flow replaces each fence with the changes in the range and 3 lines of context. Give lines= for each change you discuss. Without lines=, Flow shows all changes in the file.",
  "Flow reads the uncommitted changes when the file has them, and the committed branch changes when it does not. Add view=uncommitted or view=branch to choose. Add branch=<name> to show the committed changes of another local branch, for example a different branch of a stack.",
  "When you give a Subagent a task that reports diffs, give it these instructions.",
].join("\n");
