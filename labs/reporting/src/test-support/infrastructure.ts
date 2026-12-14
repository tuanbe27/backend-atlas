import { GenericContainer, Wait } from 'testcontainers';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { Pool } from 'pg';
import { kafka } from '../shared/kafka';

export async function startInfrastructure() {
  const postgres = await new PostgreSqlContainer('timescale/timescaledb:2.32.3-pg16').start();
  const db = new Pool({ connectionString:postgres.getConnectionUri() });
  let brokerContainer: Awaited<ReturnType<GenericContainer['start']>> | undefined;
  const stop = async () => {
    await db.end();
    await Promise.all([brokerContainer?.stop(),postgres.stop()]);
  };
  try {
    // Docker assigns the host port at start. Supply the external listener *after*
    // mapping; the broker's internal listener and the controller never use it.
    brokerContainer = await new GenericContainer('apache/kafka:4.2.0')
      .withExposedPorts(9092)
      .withEnvironment({
        KAFKA_NODE_ID:'1', KAFKA_PROCESS_ROLES:'broker,controller',
        KAFKA_CONTROLLER_QUORUM_VOTERS:'1@localhost:9093',
        KAFKA_CONTROLLER_LISTENER_NAMES:'CONTROLLER',
        KAFKA_INTER_BROKER_LISTENER_NAME:'INTERNAL',
        KAFKA_LISTENERS:'EXTERNAL://:9092,CONTROLLER://:9093,INTERNAL://:9094',
        KAFKA_LISTENER_SECURITY_PROTOCOL_MAP:'CONTROLLER:PLAINTEXT,EXTERNAL:PLAINTEXT,INTERNAL:PLAINTEXT',
        KAFKA_OFFSETS_TOPIC_REPLICATION_FACTOR:'1', KAFKA_OFFSETS_TOPIC_NUM_PARTITIONS:'3',
        KAFKA_TRANSACTION_STATE_LOG_REPLICATION_FACTOR:'1', KAFKA_TRANSACTION_STATE_LOG_MIN_ISR:'1',
        KAFKA_GROUP_INITIAL_REBALANCE_DELAY_MS:'0', KAFKA_GROUP_MIN_SESSION_TIMEOUT_MS:'1000',
        KAFKA_LOG_RETENTION_CHECK_INTERVAL_MS:'100', KAFKA_AUTO_CREATE_TOPICS_ENABLE:'false', KAFKA_LOG_CLEANER_BACKOFF_MS:'100',
        KAFKA_LOG_CLEANER_DEDUPE_BUFFER_SIZE:'33554432', KAFKA_HEAP_OPTS:'-Xms256m -Xmx512m',
      })
      .withEntrypoint(['/bin/bash','-ec'])
      .withCommand(['echo waiting-for-listener; until test -s /tmp/listener; do sleep 0.1; done; ' +
        'export KAFKA_ADVERTISED_LISTENERS="$(cat /tmp/listener)"; exec /etc/kafka/docker/run'])
      .withWaitStrategy(Wait.forLogMessage('waiting-for-listener'))
      .start();
    const broker = brokerContainer.getHost()+':'+brokerContainer.getMappedPort(9092);
    await brokerContainer.exec(['sh','-c','printf %s "$1" > /tmp/listener','sh',
      'EXTERNAL://'+broker+',INTERNAL://localhost:9094']);
    const result = await brokerContainer.exec(['bash','-ec',
      'timeout 80 bash -c "until echo >/dev/tcp/localhost/9094 2>/dev/null; do sleep 0.2; done"']);
    if (result.exitCode !== 0) throw new Error('Kafka did not open its internal listener');
    const admin = kafka(broker).admin();
    await admin.connect();
    await admin.listTopics({timeout:30000});
    return { db, broker, admin, close:async () => { try { await admin.disconnect(); } finally { await stop(); } } };
  } catch (e) {
    await stop();
    throw e;
  }
}
