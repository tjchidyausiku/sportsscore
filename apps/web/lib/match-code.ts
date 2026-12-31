import 'server-only';
import QRCode from 'qrcode';
import { webOrigin } from './env';

/** A QR code as one path of black squares, in a square that is `size` wide with its margin. */
export interface QrPicture {
  size: number;
  path: string;
}

/** The margin that the standard asks for, in squares. */
const MARGIN = 4;

/**
 * What the QR code of a match code holds. The code stands behind the `#`, which browsers keep to
 * themselves: no server, log or other website gets it.
 */
export const joinLink = (code: string): string => `${webOrigin()}/join#${code}`;

/** Made here, so that the code is told to nobody else. */
export function joinQr(code: string): QrPicture {
  const { modules } = QRCode.create(joinLink(code), { errorCorrectionLevel: 'M' });
  let path = '';
  for (let y = 0; y < modules.size; y++) {
    for (let x = 0; x < modules.size; x++) {
      const from = x;
      while (x < modules.size && modules.get(y, x)) x++;
      const width = x - from;
      if (width > 0) path += `M${from + MARGIN} ${y + MARGIN}h${width}v1h-${width}z`;
    }
  }
  return { size: modules.size + 2 * MARGIN, path };
}
