export function topics(runId: string) {
  const key = runId.slice(0,8);
  const prefix = 'ko.'+key+'.';
  return { orders:prefix+'orders', dlt:prefix+'orders.dlt', state:prefix+'order-state', group:'projector.'+key };
}
