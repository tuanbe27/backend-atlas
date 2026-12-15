// Change one consumer choice per scenario; test expectations never change.
export const strategy: { defaultRead: 'default' | 'updateLookup'; pointInTime: 'required' | 'updateLookup'; checkpoint: 'first' | 'atomic'; deduplicate: boolean; fenceSnapshot: boolean; keepToken: boolean; invalidation: 'resumeAfter' | 'startAfter'; rebuildOnGap: boolean } = {
  defaultRead: 'updateLookup',
  pointInTime: 'updateLookup',
  checkpoint: 'first',
  deduplicate: false,
  fenceSnapshot: false,
  keepToken: false,
  invalidation: 'resumeAfter',
  rebuildOnGap: false,
} as const;

