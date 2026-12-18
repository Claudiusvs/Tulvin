/**
 * Tulvin notes — AI note drafts for a Zettelkasten vault.
 *
 * A SessionEnd hook queues each session's conversation (enqueueSession); a
 * scheduled station (station.ts) asks a model for at most three ideas worth a
 * permanent note and writes each as one fleeting draft in zettelkasten/_inbox/,
 * with tags, provenance and candidate links that each give a reason. Drafts
 * the person leaves for 30 days move to 4-archives/zettelkasten-inbox/.
 * Nothing is deleted, and permanent/ is never written.
 */

export * from './drafts';
export * from './station';
