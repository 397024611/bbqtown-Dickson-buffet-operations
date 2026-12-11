import { neon } from "@neondatabase/serverless";
import { createHash, randomBytes } from "node:crypto";

export type ServicePeriod = { open: string; close: string };
export type DayHours = { enabled: boolean; periods: ServicePeriod[] };
export type BookingSettings = {
  enabled: boolean;
  slotMinutes: number;
  maxCoversPerHour: number;
  maxPartySize: number;
  bookingWindowDays: number;
  hours: DayHours[];
};

export const defaultSettings: BookingSettings = {
  enabled: true,
  slotMinutes: 30,
  maxCoversPerHour: 40,
  maxPartySize: 40,
  bookingWindowDays: 60,
  hours: [
    { enabled: true, periods: [{ open: "11:30", close: "14:00" }, { open: "17:00", close: "20:30" }] },
    ...Array.from({ length: 5 }, () => ({ enabled: true, periods: [{ open: "17:00", close: "20:30" }] })),
    { enabled: true, periods: [{ open: "11:30", close: "14:00" }, { open: "17:00", close: "20:30" }] },
  ],
};

export function getSql() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not configured");
  return neon(url);
}

export async function ensureReservationSchema() {
  const sql = getSql();
  await sql`
    CREATE TABLE IF NOT EXISTS booking_settings (
      id integer PRIMARY KEY,
      payload jsonb NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT booking_settings_singleton CHECK (id = 1)
    )
  `;
  await sql`
    CREATE TABLE IF NOT EXISTS reservations (
      id bigserial PRIMARY KEY,
      reference text UNIQUE NOT NULL,
      booking_date date NOT NULL,
      booking_time time NOT NULL,
      party_size integer NOT NULL CHECK (party_size > 0),
      guest_name text NOT NULL,
      phone text NOT NULL,
      email text,
      notes text,
      status text NOT NULL DEFAULT 'confirmed',
      source text NOT NULL DEFAULT 'online',
      management_token_hash text,
      cancelled_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `;
  await sql`ALTER TABLE reservations ADD COLUMN IF NOT EXISTS management_token_hash text`;
  await sql`ALTER TABLE reservations ADD COLUMN IF NOT EXISTS cancelled_at timestamptz`;
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS reservations_management_token_idx ON reservations (management_token_hash) WHERE management_token_hash IS NOT NULL`;
  await sql`CREATE INDEX IF NOT EXISTS reservations_service_idx ON reservations (booking_date, booking_time, status)`;
  return sql;
}

export async function readSettings(): Promise<BookingSettings> {
  const sql = await ensureReservationSchema();
  const [row] = await sql`SELECT payload FROM booking_settings WHERE id = 1`;
  if (!row) return defaultSettings;
  const payload = typeof row.payload === "string" ? JSON.parse(row.payload) : row.payload;
  return { ...defaultSettings, ...payload } as BookingSettings;
}

export function validDate(value: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

export function validTime(value: string) {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}

export function minutes(value: string) {
  const [hour, minute] = value.split(":").map(Number);
  return hour * 60 + minute;
}

// One-off closures for online bookings only. Staff can still manage bookings.
const publicBookingBlackoutDates = new Set(["2026-12-24", "2026-12-25", "2026-12-26", "2027-01-01"]);

export function slotsForDate(settings: BookingSettings, date: string) {
  if (publicBookingBlackoutDates.has(date)) return [];
  const day = new Date(`${date}T12:00:00+10:00`).getDay();
  const hours = settings.hours[day];
  if (!settings.enabled || !hours?.enabled) return [];
  const result: string[] = [];
  for (const period of hours.periods) {
    const start = minutes(period.open);
    const end = minutes(period.close);
    for (let value = start; value <= end; value += settings.slotMinutes) {
      result.push(`${String(Math.floor(value / 60)).padStart(2, "0")}:${String(value % 60).padStart(2, "0")}`);
    }
  }
  return [...new Set(result)].sort();
}

export function makeReference() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "BT-";
  for (let i = 0; i < 6; i += 1) code += chars[Math.floor(Math.random() * chars.length)];
  return code;
}

export function makeManagementToken() {
  return randomBytes(32).toString("base64url");
}

export function hashManagementToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

export function validManagementToken(token: string) {
  return /^[A-Za-z0-9_-]{43}$/.test(token);
}

export function validEmail(value: string) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) && value.length <= 160;
}
