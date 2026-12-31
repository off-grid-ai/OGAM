import { useEffect, useState } from 'react';
import type { LiteRtNpu } from '@ogai/react-native';
import { hardwareService } from '../services/hardware';

/** This phone's NPU for LiteRT models, as OGAI-E's checks found it; none until they answer. */
export function useLiteRtNpu(): LiteRtNpu | undefined {
  const [npu, setNpu] = useState<LiteRtNpu>();
  useEffect(() => {
    let live = true;
    hardwareService.getLiteRtNpu().then(found => { if (live) setNpu(found); }).catch(() => undefined);
    return () => { live = false; };
  }, []);
  return npu;
}
