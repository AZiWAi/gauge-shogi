import {
  ACTION_COOLDOWN_MS,
  canPromote,
  dropPiece,
  getActionBlockReason,
  getDropViolation,
  getHandPieceManaCost,
  getLegalMoves,
  getPieceCooldownUntil,
  getPieceManaCost,
  movePiece,
  mustPromote,
  promotePiece,
} from "@/lib/shogi";
import type { GameAction, GameActionResult, GameState } from "@/types/shogi";

const samePosition = (
  left: { row: number; col: number },
  right: { row: number; col: number },
) => left.row === right.row && left.col === right.col;

export function resolveGameAction(
  state: GameState,
  action: GameAction,
  now: number,
): GameActionResult {
  if (action.kind === "drop") {
    const cost = getHandPieceManaCost(action.type);
    const blockReason = getActionBlockReason({
      cooldownUntil: state.cooldownUntil[action.player],
      cost,
      isGameOver: Boolean(state.winner),
      isValid:
        state.hands[action.player][action.type] > 0 &&
        getDropViolation(
          state.board,
          action.type,
          action.player,
          action.position,
        ) === null,
      mana: state.mana[action.player],
      now,
    });

    if (blockReason) {
      return {
        action,
        blockReason,
        canPromote: false,
        didPromote: false,
        movingPiece: null,
        state,
        success: false,
      };
    }

    const board = dropPiece(
      state.board,
      action.type,
      action.player,
      action.position,
    );

    return {
      action,
      blockReason: null,
      canPromote: false,
      didPromote: false,
      movingPiece: { type: action.type, player: action.player },
      state: {
        ...state,
        board,
        cooldownUntil: {
          ...state.cooldownUntil,
          [action.player]: now + ACTION_COOLDOWN_MS,
        },
        hands: {
          ...state.hands,
          [action.player]: {
            ...state.hands[action.player],
            [action.type]: state.hands[action.player][action.type] - 1,
          },
        },
        mana: {
          ...state.mana,
          [action.player]: state.mana[action.player] - cost,
        },
      },
      success: true,
    };
  }

  const movingPiece = state.board[action.from.row]?.[action.from.col] ?? null;
  const cost = movingPiece ? getPieceManaCost(movingPiece) : 0;
  const isValid = Boolean(
    movingPiece &&
      getLegalMoves(state.board, action.from).some((move) =>
        samePosition(move, action.to),
      ),
  );
  const blockReason = getActionBlockReason({
    cooldownUntil: movingPiece
      ? getPieceCooldownUntil(
          movingPiece,
          state.cooldownUntil[movingPiece.player],
        )
      : 0,
    cost,
    isGameOver: Boolean(state.winner),
    isValid,
    mana: movingPiece ? state.mana[movingPiece.player] : 0,
    now,
  });

  if (!movingPiece || blockReason) {
    return {
      action,
      blockReason: blockReason ?? "invalid",
      canPromote: false,
      didPromote: false,
      movingPiece,
      state,
      success: false,
    };
  }

  const capturedPiece = state.board[action.to.row][action.to.col];
  const promotionAvailable = canPromote(movingPiece, action.from, action.to);
  const promotionRequired = mustPromote(movingPiece, action.to);
  const shouldPromote = promotionRequired || (promotionAvailable && action.promote);
  const movedBoard = movePiece(state.board, action.from, action.to);
  const board = shouldPromote
    ? promotePiece(movedBoard, action.to)
    : movedBoard;
  const hands = capturedPiece && capturedPiece.type !== "king"
    ? {
        ...state.hands,
        [movingPiece.player]: {
          ...state.hands[movingPiece.player],
          [capturedPiece.type]:
            state.hands[movingPiece.player][capturedPiece.type] + 1,
        },
      }
    : state.hands;

  return {
    action,
    blockReason: null,
    canPromote: promotionAvailable && !promotionRequired,
    didPromote: shouldPromote,
    movingPiece,
    state: {
      ...state,
      board,
      cooldownUntil: {
        ...state.cooldownUntil,
        [movingPiece.player]: now + ACTION_COOLDOWN_MS,
      },
      hands,
      mana: {
        ...state.mana,
        [movingPiece.player]: state.mana[movingPiece.player] - cost,
      },
      winner: capturedPiece?.type === "king" ? movingPiece.player : null,
    },
    success: true,
  };
}
