/** What this phone gives its models, as OGAI-E says it, for a test that fills the phone up. Read at the call, so it
 *  follows the phone the test set up. */
export function modelBudgetMB(): number {
  const { modelLimitMB } = require('@ogai/react-native') as typeof import('@ogai/react-native');
  const { hardwareService } = require('../../src/services/hardware') as typeof import('../../src/services/hardware');
  return Math.round(modelLimitMB(hardwareService.getTotalMemoryGB() * 1024));
}
