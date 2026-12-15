// Change one consumer choice per scenario; test expectations never change.
export const strategy: {
  defaultRead: 'default' | 'updateLookup';
  pointInTime: 'required' | 'updateLookup';
  checkpoint: 'first' | 'atomic';
  deduplicate: boolean;
  fenceSnapshot: boolean;
  keepToken: boolean;
  invalidation: 'resumeAfter' | 'startAfter';
  rebuildOnGap: boolean;
} = {
  defaultRead: 'default',
  pointInTime: 'required',
  checkpoint: 'atomic',
  deduplicate: true,
  fenceSnapshot: true,
  keepToken: true,
  invalidation: 'startAfter',
  rebuildOnGap: true,
};
