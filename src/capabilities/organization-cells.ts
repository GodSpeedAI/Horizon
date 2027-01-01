/**
 * Working with teams on another machine. Workbench holds the keys, signs what is sent and judges what comes in; this desk
 * only lets the person say who may ask which of their teams for what, and shows it. An invitation lets somebody else start
 * work here, so it waits for the code on the terminal.
 */
import { z } from "zod";
import type { Access } from "../adapters/workshop.ts";
import { NoteRefused } from "./notes.ts";
import type { OrganizationPorts } from "./organization.ts";
import { call, folders, runningTeams, served, type Standing, type Team } from "./organization-work.ts";

export interface Guest { readonly standing: Standing; /** How what it has opened is known. */ readonly openedStanding: Standing; readonly id: string; readonly name: string; readonly cellId: string | null; readonly institutionId: string; readonly limits: { readonly open: number; readonly perDay: number }; readonly expiresAt: string; readonly status: string; readonly openedToday: number }
export interface Host { readonly standing: Standing; readonly participant: string; readonly cellId: string; readonly name: string; readonly institution: string; readonly url: string; readonly expiresAt: string; readonly status: string }
export interface CellsView { readonly connected: boolean; readonly words: string; readonly guests: readonly Guest[]; readonly hosts: readonly Host[]; readonly teams: readonly Team[]; readonly folders: readonly { readonly id: string; readonly name: string }[] }

const text = z.string().trim().min(1), ref = text.max(120);
export const CellsInput = z.discriminatedUnion("op", [
  z.object({ op: z.literal("cells") }).strict(),
  z.object({ op: z.literal("invite"), team: ref, name: text.max(100), url: text.max(300), folder: ref, open: z.number().int().min(1).max(20), per_day: z.number().int().min(1).max(200), days: z.number().int().min(1).max(365) }).strict(),
  z.object({ op: z.literal("join"), code: text.max(4000), name: text.max(100) }).strict(),
  z.object({ op: z.literal("withdraw"), cell: ref }).strict(),
]);

async function view(ports: OrganizationPorts, access: Access): Promise<CellsView> {
  if (access.kind !== "ready") return { connected: false, words: access.words, guests: [], hosts: [], teams: [], folders: [] };
  const [{ mayAskUs, weMayAsk }, teams, places] = await Promise.all([call<{ mayAskUs: readonly Guest[]; weMayAsk: readonly Host[] }>(access, "cell.list", {}, false), runningTeams(ports, access), folders(access)]);
  if (!Array.isArray(mayAskUs) || !Array.isArray(weMayAsk)) throw new NoteRefused("Workbench did not answer in a form this desk can read.");
  return { connected: true, words: "", guests: mayAskUs.map((g) => ({ ...g, standing: served(g.standing), openedStanding: served(g.openedStanding) })), hosts: weMayAsk.map((h) => ({ ...h, standing: served(h.standing) })), teams: teams.filter((t) => !t.id.startsWith("cell:")), folders: places };
}

export async function changeCells(ports: OrganizationPorts, access: Access, input: unknown): Promise<{ readonly cells: CellsView; readonly code?: string }> {
  const asked = CellsInput.safeParse(input);
  if (!asked.success) throw new NoteRefused(`That could not be read (${asked.error.issues[0]?.path.join(".") || "request"}). Nothing was changed.`);
  const body = asked.data;
  switch (body.op) {
    case "cells": break;
    case "invite": {
      const { teams, folders: places } = await view(ports, access);
      const team = teams.find((t) => t.id === body.team);
      if (team === undefined) throw new NoteRefused(access.kind === "ready" ? "Choose one of your running teams. Nothing was changed." : access.words);
      const wait = await ports.confirm("horizon.organization.invite", { institution: body.team, name: body.name, url: body.url, folder: body.folder, open: String(body.open), per_day: String(body.per_day), days: String(body.days) },
        `Invite "${body.name}" (at ${body.url}) to send work to your team "${team.title}" in the folder "${places.find((f) => f.id === body.folder)?.name ?? body.folder}": at most ${body.open} open at once and ${body.per_day} a day, for ${body.days} days`);
      if (wait) throw new NoteRefused(wait.message);
      const { code } = await call<{ readonly code: string }>(access, "cell.invite", { institutionId: body.team, name: body.name, url: body.url, workspaceId: body.folder, limits: { open: body.open, perDay: body.per_day }, expiresAt: new Date(ports.now().getTime() + body.days * 86_400_000).toISOString() }, true);
      return { cells: await view(ports, access), code };
    }
    case "join": {
      // Joining lets another team send this one work.
      const wait = await ports.confirm("horizon.organization.join", { code: body.code, name: body.name }, `Accept the invitation as "${body.name}". Joining lets another team send this one work`);
      if (wait) throw new NoteRefused(wait.message);
      await call(access, "cell.join", { code: body.code, name: body.name }, true);
      break;
    }
    case "withdraw": await call(access, "cell.withdraw", { id: body.cell }, true); break;
  }
  return { cells: await view(ports, access) };
}
