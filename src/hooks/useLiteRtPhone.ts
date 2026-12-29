import { useEffect, useState } from 'react';
import type { LiteRtPhone } from '@offgrid/models';
import { hardwareService } from '../services/hardware';

const UNKNOWN: LiteRtPhone = { soc: null, npuUsable: false };

/** This phone's chip and NPU verdict for the LiteRT NPU rules; "no NPU" until the native probe answers. */
export function useLiteRtPhone(): LiteRtPhone {
  const [phone, setPhone] = useState<LiteRtPhone>(UNKNOWN);
  useEffect(() => {
    let live = true;
    hardwareService.getLiteRtPhone().then(p => { if (live) setPhone(p); }).catch(() => undefined);
    return () => { live = false; };
  }, []);
  return phone;
}
