# Recorded RabbitMQ scenarios

These five files originate in the `trace-fixtures-rabbitmq` artifact of this lab's pull-request workflow, not a local run. Each file records its own `gitSha`, `ciRunUrl`, test name and source path. The recording commit precedes the fixture commit. No TypeScript changes are allowed between those commits.

| Fixture | Test | Read it for |
|---|---|---|
| `rq-routing.json` | T1 | Routing key, exchange and confirmation or return |
| `rq-redelivery.json` | T2 | Second delivery after a child process exits and one persisted effect |
| `rq-retry-parking.json` | T4 | Delay tier, broker death headers, final rejection and parking |
| `rq-unroutable.json` | T6 | Returned mandatory publish instead of API success |
| `rq-ordering.json` | T7 | Baseline DB order, then real nack/requeue and acknowledgements from the test reader |

Each step contains an observed event, sent rows, processed message keys, counters and sampled RabbitMQ queue statistics for the run's seven declared queues. T1's transient exclusive probe is not part of the declared run topology. The recorder receives PostgreSQL notifications and reads the database and HTTP management API afterwards. The counters are sampled asynchronously: a step may already include later effects or still show older queue counts. Do not infer a state transition or causal order solely from the snapshot. T7's test reader acknowledges its second batch directly on a broker channel; its acknowledgements are not additional application inserts.

Use `TRACE_EXPORT_DIR=$(mktemp -d) npm run trace:export` from the lab directory to make fresh local recordings. These contain new IDs and times and will **not** have the same digests as the committed files.
