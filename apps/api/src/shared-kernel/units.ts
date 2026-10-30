import { ValidationError } from './errors.js';

export type Dimension = 'MASS' | 'VOLUME' | 'COUNT';

export const UNIT_CODES = ['kg', 'g', 'mg', 'L', 'mL', 'un'] as const;
export type UnitCode = (typeof UNIT_CODES)[number];

export interface UnitDefinition {
  readonly code: UnitCode;
  readonly dimension: Dimension;
  /** How many base units one unit holds. */
  readonly factor: bigint;
  /** Decimal places needed to express one base unit in this unit (log10 of factor). */
  readonly scale: number;
}

/**
 * Base units are a ten-millionth of a kg (0.1 mg) and of a litre (0.1 µL): formulas are written with up
 * to 7 decimals in kg and L.
 */
const UNITS: Record<UnitCode, UnitDefinition> = {
  kg: { code: 'kg', dimension: 'MASS', factor: 10_000_000n, scale: 7 },
  g: { code: 'g', dimension: 'MASS', factor: 10_000n, scale: 4 },
  mg: { code: 'mg', dimension: 'MASS', factor: 10n, scale: 1 },
  L: { code: 'L', dimension: 'VOLUME', factor: 10_000_000n, scale: 7 },
  mL: { code: 'mL', dimension: 'VOLUME', factor: 10_000n, scale: 4 },
  un: { code: 'un', dimension: 'COUNT', factor: 1n, scale: 0 },
};

/** The smallest named unit of each dimension (for messages). */
export const BASE_UNIT: Record<Dimension, UnitCode> = { MASS: 'mg', VOLUME: 'mL', COUNT: 'un' };

export function isUnitCode(value: unknown): value is UnitCode {
  return typeof value === 'string' && (UNIT_CODES as readonly string[]).includes(value);
}

export function unit(code: string): UnitDefinition {
  if (!isUnitCode(code)) {
    throw new ValidationError('quantity.unknown_unit', `Unidad desconocida: "${code}".`, {
      unit: code,
      allowed: UNIT_CODES,
    });
  }
  return UNITS[code];
}
