import { setTimeout as delay } from 'node:timers/promises';
import { CODES } from '@confluentinc/kafka-javascript';
import { admin, names } from './core';

export async function createTopics(id: string) {
  const { topic, dlt } = names(id);
  await admin.createTopics({ topics: [
    { topic, numPartitions: 3, replicationFactor: 1 },
    { topic: dlt, numPartitions: 1, replicationFactor: 1 },
  ] });
  for (let i = 0; i < 100; i++) {
    try {
      const m = await admin.fetchTopicMetadata({ topics: [topic, dlt] });
      if (m.length === 2 && m.every(t => t.partitions.length === (t.name === topic ? 3 : 1) &&
          t.partitions.every(p => p.leader >= 0))) return;
    } catch (error) {
      // A topic can be acknowledged before the broker exposes its leader.
      const transient = [CODES.ERRORS.ERR_UNKNOWN_TOPIC_OR_PART, CODES.ERRORS.ERR_LEADER_NOT_AVAILABLE];
      if (!transient.includes((error as { code: number }).code)) throw error;
    }
    await delay(100);
  }
  throw new Error('Kafka leaders not ready');
}

export async function watermarks(topic: string) {
  return (await admin.fetchTopicOffsets(topic)).map(p => ({
    partition: p.partition, highWatermark: Number(p.high),
  })).sort((a,b) => a.partition - b.partition);
}

export async function offsets(topic: string, groupId: string) {
  const known = await admin.listGroups();
  if (known.errors.length) throw known.errors[0];
  const exists = known.groups.some(g => g.groupId === groupId);
  const values = exists
    ? (await admin.fetchOffsets({ groupId, topics: [{ topic, partitions: [0, 1, 2] }] }))[0].partitions : [];
  const marks = await watermarks(topic);
  if (marks.length !== 3) throw new Error('Missing partitions');
  const committed = marks.map(({ partition, highWatermark }) => {
    const value = values.find(p => p.partition === partition);
    if (value?.error) throw value.error;
    const offset = value && Number(value.offset) >= 0 ? Number(value.offset) : null;
    return { partition, offset, lag: highWatermark - (offset ?? 0) };
  });
  return { exists, marks, committed, lag: committed.reduce((n, c) => n + c.lag, 0) };
}

export async function kafkaSnapshot(id: string, replay: boolean) {
  const n = names(id);
  const groupId = replay ? n.replay : n.group;
  const { exists, marks, committed, lag } = await offsets(n.topic, groupId);
  const group = exists ? (await admin.describeGroups([groupId])).groups[0] : undefined;
  if (group?.error) throw group.error;
  if (exists && !group?.members) throw new Error('Incomplete Kafka group description');
  const members = (group?.members ?? []).map(member => ({
    instanceId: member.clientId, partitions: member.assignment.topicPartitions.map(p => p.partition),
  }));
  return {
    topics: [{ name: n.topic, partitions: marks }, { name: n.dlt, partitions: await watermarks(n.dlt) }],
    // Manual assignment: Kafka stores the group's offsets but has no subscribed members.
    group: { id: groupId, members, committed }, lag,
  };
}
