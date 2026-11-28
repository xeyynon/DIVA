import type { WithheldView } from '@diva/contracts';
import type { Api } from './api/client';

/** The rows name another certificate holder, so only the state office is shown them (and only it asks). */
export function loadWithheld(api: Pick<Api, 'withheld'>, batchId: string, stateOffice: boolean): Promise<WithheldView[]> {
  return stateOffice ? api.withheld(batchId) : Promise.resolve([]);
}
