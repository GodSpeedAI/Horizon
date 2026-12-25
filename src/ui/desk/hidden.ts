/** The desk said no because the screen is being shown to others. What was read before may not stay in view either. */
export class Hidden extends Error {
  constructor() { super("This is hidden while you are presenting."); }
}
/** An answer that others may not see is not read at all. */
export const seen = (reply: Response): Response => { if (reply.status === 403) throw new Hidden(); return reply; };
