# A branch with a pull request has only the Pull Request Tour

Builds on the Tour of the Git pane and the Pull Request Tour of the Pull Requests page.

A branch had two Tours: the Agent Session Tour in Changes → Branch, and the Pull Request Tour on the
Pull Requests page. Both describe the same commits, but they were written twice, paid twice, and
could disagree.

When a branch has a pull request, the Git pane shows the Pull Request Tour in the Tour tab of the
pull request. The Session Host writes it from a read-only copy of the pull request head, keyed by
the repository and number, so the Git pane and the Pull Requests page share one Tour. Its Spend is a
Pull Request Tour, not the Agent Session's. Changes → Branch (Diff and Tour) stays only while the
branch has no pull request.

Consequences:

- The Tour describes the pushed head, not local commits. It is out of date when the head moves on,
  and the pane offers to run it again.
- A read-only Agent Session still cannot start it from the Git pane.
