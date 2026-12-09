export interface ParsedGpsFix {
  latitude: number;
  longitude: number;
  altitudeMeters?: number;
  speedMetersPerSec?: number;
  headingDegrees?: number;
  satellites?: number;
  hdop?: number;
  nmeaSentence?: string;
}

function nmeaCoordToDecimal(raw: string, hemisphere: string): number | null {
  if (!raw || !hemisphere) return null;
  const numeric = Number.parseFloat(raw);
  if (!Number.isFinite(numeric)) return null;

  const degrees = Math.floor(numeric / 100);
  const minutes = numeric - degrees * 100;
  let decimal = degrees + minutes / 60;
  if (hemisphere === 'S' || hemisphere === 'W') {
    decimal = -decimal;
  }
  return decimal;
}

/**
 * Parses standard NMEA-0183 sentences ($GPGGA, $GNGGA, $GPRMC, $GNRMC)
 * streamed by Bluetooth GNSS receivers over BLE UART or SPP bridges.
 */
export function parseNmeaSentence(sentence: string): ParsedGpsFix | null {
  const trimmed = sentence.trim();
  if (!trimmed.startsWith('$')) return null;

  const body = trimmed.split('*')[0];
  const fields = body.split(',');
  const talkerType = fields[0]?.slice(3);

  if (talkerType === 'GGA' && fields.length >= 10) {
    const fixQuality = Number.parseInt(fields[6] ?? '0', 10);
    if (!fixQuality) return null;

    const lat = nmeaCoordToDecimal(fields[2] ?? '', fields[3] ?? '');
    const lon = nmeaCoordToDecimal(fields[4] ?? '', fields[5] ?? '');
    if (lat === null || lon === null) return null;

    const satellites = Number.parseInt(fields[7] ?? '', 10);
    const hdop = Number.parseFloat(fields[8] ?? '');
    const altitude = Number.parseFloat(fields[9] ?? '');
    return {
      latitude: lat,
      longitude: lon,
      satellites: Number.isFinite(satellites) ? satellites : undefined,
      hdop: Number.isFinite(hdop) ? hdop : undefined,
      altitudeMeters: Number.isFinite(altitude) ? altitude : undefined,
      nmeaSentence: trimmed,
    };
  }

  if (talkerType === 'RMC' && fields.length >= 9) {
    if (fields[2] !== 'A') return null;

    const lat = nmeaCoordToDecimal(fields[3] ?? '', fields[4] ?? '');
    const lon = nmeaCoordToDecimal(fields[5] ?? '', fields[6] ?? '');
    if (lat === null || lon === null) return null;

    const knots = Number.parseFloat(fields[7] ?? '');
    const heading = Number.parseFloat(fields[8] ?? '');
    return {
      latitude: lat,
      longitude: lon,
      speedMetersPerSec: Number.isFinite(knots) ? knots * 0.514444 : undefined,
      headingDegrees: Number.isFinite(heading) ? heading : undefined,
      nmeaSentence: trimmed,
    };
  }

  return null;
}

/**
 * Parses Bluetooth SIG Location and Speed characteristic (0x2A67) payload bytes.
 */
export function parseBleLocationAndSpeed(bytes: Uint8Array): ParsedGpsFix | null {
  if (bytes.length < 2) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const flags = view.getUint16(0, true);
  let offset = 2;

  let speedMetersPerSec: number | undefined;
  if (flags & 0x01) {
    if (offset + 2 > bytes.length) return null;
    speedMetersPerSec = view.getUint16(offset, true) / 100;
    offset += 2;
  }

  if (flags & 0x02) {
    offset += 3;
  }

  if (!(flags & 0x04) || offset + 8 > bytes.length) {
    return null;
  }

  const latitude = view.getInt32(offset, true) * 1e-7;
  const longitude = view.getInt32(offset + 4, true) * 1e-7;
  offset += 8;

  let altitudeMeters: number | undefined;
  if ((flags & 0x08) && offset + 3 <= bytes.length) {
    const raw =
      bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16);
    const signed = raw & 0x800000 ? raw - 0x1000000 : raw;
    altitudeMeters = signed / 100;
    offset += 3;
  }

  let headingDegrees: number | undefined;
  if ((flags & 0x10) && offset + 2 <= bytes.length) {
    headingDegrees = view.getUint16(offset, true) / 100;
  }

  return {
    latitude,
    longitude,
    altitudeMeters,
    speedMetersPerSec,
    headingDegrees,
  };
}
