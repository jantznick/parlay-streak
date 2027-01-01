/** Ending a player's sign-ins, and deleting a player with everything that is theirs. */
import type { Prisma, PrismaClient } from '@prisma/client';

type Tx = Prisma.TransactionClient;

/** Sign the player out everywhere. The session store only keeps the player's id inside `sess`, not in user_id. */
export async function endSessions(tx: Tx | PrismaClient, userId: string): Promise<void> {
  await tx.$executeRaw`DELETE FROM session WHERE user_id = ${userId} OR sess->>'userId' = ${userId}`;
}

/**
 * Delete the player for good. Picks, parlays, streak rows and sign-in links go with the player (the database does
 * that), so the leaderboards no longer have them either. Returns false if the player is already gone.
 */
export async function deleteAccount(prisma: PrismaClient, userId: string): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    // The same lock as a change to the streak, so a result cannot be counted halfway
    await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId} FOR UPDATE`;
    await endSessions(tx, userId);
    await forgetAdmin(tx, userId);
    const { count } = await tx.user.deleteMany({ where: { id: userId } });
    return count > 0;
  });
}

/** A result entered or corrected by hand keeps who did it. The result stays, the name goes. */
async function forgetAdmin(tx: Tx, userId: string): Promise<void> {
  const bets = await tx.$queryRaw<Array<{ id: string; metadata: any }>>`
    SELECT id, metadata FROM bets WHERE metadata::text LIKE ${`%"${userId}"%`} FOR UPDATE`;
  const forget = (entry: any) => (entry?.by?.id === userId ? { ...entry, by: { id: null, username: 'deleted account' } } : entry);
  for (const { id, metadata } of bets) {
    await tx.bet.update({
      where: { id },
      data: {
        metadata: {
          ...metadata,
          ...(metadata.settledByHand ? { settledByHand: forget(metadata.settledByHand) } : {}),
          ...(metadata.corrections ? { corrections: metadata.corrections.map(forget) } : {}),
        },
      },
    });
  }
}
