# Revailo technical assessment

Two packages, each with a feature finished and pre-existing defects fixed:

| Package | What | Run the tests |
| --- | --- | --- |
| [`takeoff/`](takeoff/) | Assessment A: construction takeoff engine, per-wall height | `cd takeoff && npm test` (Node 20+) |
| [`cad/`](cad/) | Assessment B: Draft placement subsystem, `PreviewSession` | `cd cad && python3 run_tests.py` (Python 3.9+) |

- **[HANDOFF.md](HANDOFF.md)**: what I found, what I changed and why, how it's verified,
  and what's left. Start here.
- [task-specification.md](task-specification.md): the brief as supplied.

The first commit is the assessment exactly as supplied. Each commit after it is one
concern; the commit messages explain the defect and the fix.
