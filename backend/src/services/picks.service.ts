/**
 * Saving picks. One question can be picked once as a single pick, and once in any one parlay.
 * The same question in different parlays is allowed (docs/USER_BET_SELECTION.md).
 *
 * The two partial unique indexes on user_bet_selections hold this when requests arrive together.
 */
import { Prisma, type PrismaClient } from '@prisma/client';

type Tx = Prisma.TransactionClient;

const withGame = { bet: { include: { game: true } } } satisfies Prisma.UserBetSelectionInclude;

const alreadyPicked = (where: string) =>
  Object.assign(new Error(`You already have this pick ${where}`), { status: 400, code: 'ALREADY_PICKED' });

async function orAlreadyPicked<T>(save: Promise<T>, where: string): Promise<T> {
  try {
    return await save;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw alreadyPicked(where);
    throw error;
  }
}

/** The caller has checked that the bet takes picks. */
export async function saveSinglePick(prisma: PrismaClient, userId: string, betId: string, selectedSide: string) {
  const where = 'in My Picks. Remove it there first to change sides.';
  if (await prisma.userBetSelection.findFirst({ where: { userId, betId, parlayId: null } })) throw alreadyPicked(where);
  return orAlreadyPicked(prisma.userBetSelection.create({ data: { userId, betId, selectedSide } }), where);
}

export type ParlayPick = { existingSelectionId: string } | { betId: string; selectedSide: string };

/** Put a saved single pick, or a new one, in a parlay. */
export async function putInParlay(tx: Tx | PrismaClient, userId: string, parlayId: string, pick: ParlayPick) {
  const where = 'in this parlay';
  const betId =
    'betId' in pick
      ? pick.betId
      : (await tx.userBetSelection.findUniqueOrThrow({ where: { id: pick.existingSelectionId } })).betId;
  if (await tx.userBetSelection.findFirst({ where: { parlayId, betId } })) throw alreadyPicked(where);

  return orAlreadyPicked(
    'betId' in pick
      ? tx.userBetSelection.create({ data: { userId, parlayId, betId, selectedSide: pick.selectedSide }, include: withGame })
      : tx.userBetSelection.update({ where: { id: pick.existingSelectionId }, data: { parlayId }, include: withGame }),
    where
  );
}

/**
 * One pick is not a parlay: make what is left of it a single pick and delete the parlay.
 * If the player already has that question as a single pick, that one stays and this one goes.
 */
export async function turnIntoSingle(tx: Tx, parlayId: string): Promise<void> {
  const left = await tx.userBetSelection.findMany({ where: { parlayId } });
  for (const { id, userId, betId } of left) {
    if (await tx.userBetSelection.findFirst({ where: { userId, betId, parlayId: null } })) {
      await tx.userBetSelection.delete({ where: { id } });
    } else {
      await tx.userBetSelection.update({ where: { id }, data: { parlayId: null } });
    }
  }
  await tx.parlay.delete({ where: { id: parlayId } });
}
