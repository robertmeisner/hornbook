# Workflows

The workflows run model nodes and gates.

## Jev mode

With `jev` set, a fast decision service answers some small choosing steps.

| Node | Output | Reason |
| --- | --- | --- |
| harness-adjudicate.propose | Jev | it picks one disposition per finding |
| harness-groom.grill | agent | it reads the whole task |
| harness-task.implement | agent | it edits code |
| coordinator check: adjudication | Jev | it asks the same questions on request |
| coordinator check: acceptance | Jev | it asks whether each criterion is met |
