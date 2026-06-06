import { resolveGameAction } from '@/lib/game';
import {
  canPromote,
  findKing,
  getHandPieceManaCost,
  getLegalDrops,
  getLegalMoves,
  getPieceCooldownUntil,
  getPieceManaCost,
  isKingInDanger,
  isSquareAttackedBy,
  movePiece,
  promotePiece,
} from '@/lib/shogi';
import type {
  Board,
  GameAction,
  GameState,
  HandPieceType,
  Piece,
  Player,
  Position,
} from '@/types/shogi';

export const CPU_THINK_INTERVAL_MS = 800;
export const CPU_RANDOM_TOP_N = 3;
export const CPU_MIN_ACTION_SCORE = 120;
export const CPU_RESERVE_MANA = 3;
export const CPU_MAX_CANDIDATE_MOVES = 30;
export const HUMAN_MAX_REPLY_MOVES = 25;
export const CPU_SCORE_DROP_TOLERANCE = 300;
export const CPU_STALEMATE_MS = 6_000;
export const CPU_ATTACK_MODE_MANA_THRESHOLD = 4;

export type CpuStrategy =
  | 'saveMana'
  | 'developPieces'
  | 'attackKing'
  | 'defendKing';

const DEFENSE_SCORE = 10_000;
const CHECK_SCORE = 6_000;
const DROP_CHECK_SCORE = 5_500;
const CAPTURE_MULTIPLIER = 100;
const PROMOTION_SCORE = 300;
const KING_PRESSURE_SCORE = 120;
const DROP_THREAT_SCORE = 500;
const HANGING_PENALTY_MULTIPLIER = 80;
const IDLE_KING_MOVE_PENALTY = 5_000;
const KING_APPROACH_PENALTY = 300;
const REVERSE_MOVE_PENALTY = 100;
const CPU_PASSIVE_PAWN_PUSH_PENALTY = 80;
const CPU_PASSIVE_PAWN_DROP_PENALTY = 120;
const CPU_REPEATED_PAWN_PUSH_PENALTY = 150;
const LOW_MANA_PAWN_PENALTY = 180;
const KING_SAFETY_MULTIPLIER = 4;
const VALUABLE_PIECE_DANGER_MULTIPLIER = 90;
const CPU_KING_MOVE_SAFETY_THRESHOLD = 300;
const PLAYER_KING_ESCAPE_REDUCTION_SCORE = 1_200;
const OPEN_ATTACK_LINE_SCORE = 900;
const ADVANCE_ATTACKER_SCORE = 600;
const CPU_HIGH_MANA_THRESHOLD = 8;
const CPU_MANA_ADVANTAGE_ATTACK_BONUS = 300;
const PLAYER_MANA_ADVANTAGE_RISK_THRESHOLD = 3;
const HIGH_VALUE_OVEREXTEND_PENALTY = 1_200;
const PLAYER_KING_DEFENDER_CAPTURE_BONUS = 900;
const SAFE_OUTPOST_SCORE = 850;
const PRESSURE_DELTA_SCORE = 1;

export type CpuDecisionReason =
  | 'win'
  | 'kingEscape'
  | 'captureAttacker'
  | 'blockAttack'
  | 'check'
  | 'attackKingArea'
  | 'createAttackOutpost'
  | 'stripKingDefender'
  | 'openAttackLine'
  | 'advanceAttacker'
  | 'capture'
  | 'promote'
  | 'advance'
  | 'normal';

export type CpuDecision = {
  action: GameAction;
  reason: CpuDecisionReason;
  score: number;
};

export type CpuMoveHistory = GameAction[];

export type CpuStalemateState = {
  lastCpuActionAt: number;
  lastPlayerActionAt: number;
  passiveThinkCount: number;
};

const HAND_TYPES: HandPieceType[] = [
  'rook',
  'bishop',
  'gold',
  'silver',
  'knight',
  'lance',
  'pawn',
];

type RawCandidate = {
  action: GameAction;
  captured: Piece | null;
  movingPiece: Piece;
  promotes: boolean;
};

type CpuCandidate = RawCandidate & {
  attackLineGain: number;
  attackerDistanceGain: number;
  attackPressureGain: number;
  attackValue: number;
  createsSafeOutpost: boolean;
  defenderCapture: boolean;
  escapeReduction: number;
  givesCheck: boolean;
  resolvesDanger: boolean;
  score: number;
  safetyDelta: number;
  stateAfter: GameState;
  strategy: CpuStrategy;
};

type CpuEvaluationContext = {
  attackMode: boolean;
  beforeSafety: number;
  beforeValuableDanger: number;
  checkWasAvailable: boolean;
  strategy: CpuStrategy;
};

function pieceValue(piece: Piece | null): number {
  if (!piece) return 0;
  if (piece.type === 'king') return 999;
  if (piece.type === 'rook') return piece.promoted ? 12 : 10;
  if (piece.type === 'bishop') return piece.promoted ? 10 : 8;
  if (piece.type === 'gold') return 6;
  if (piece.type === 'silver') return piece.promoted ? 6 : 5;
  if (piece.type === 'knight' || piece.type === 'lance') {
    return piece.promoted ? 6 : 3;
  }
  return piece.promoted ? 6 : 1;
}

const BOARD_PIECE_VALUES: Record<Piece['type'], number> = {
  king: 100_000,
  rook: 1_000,
  bishop: 850,
  gold: 600,
  silver: 500,
  knight: 300,
  lance: 300,
  pawn: 100,
};

function boardPieceValue(piece: Piece): number {
  if (!piece.promoted) return BOARD_PIECE_VALUES[piece.type];
  if (piece.type === 'rook') return 1_300;
  if (piece.type === 'bishop') return 1_100;
  if (['silver', 'knight', 'lance', 'pawn'].includes(piece.type)) return 600;
  return BOARD_PIECE_VALUES[piece.type];
}

function distance(left: Position, right: Position): number {
  return Math.max(
    Math.abs(left.row - right.row),
    Math.abs(left.col - right.col),
  );
}

function opponentOf(player: Player): Player {
  return player === 'sente' ? 'gote' : 'sente';
}

function isInsideBoard(position: Position): boolean {
  return position.row >= 0 && position.row < 9 && position.col >= 0 && position.col < 9;
}

function isDefendedBy(board: Board, position: Position, owner: Player): boolean {
  const boardWithoutTarget = board.map((row) => [...row]);
  boardWithoutTarget[position.row][position.col] = null;
  return isSquareAttackedBy(boardWithoutTarget, position, owner);
}

function countSafeKingEscapes(board: Board, owner: Player): number {
  const king = findKing(board, owner);
  if (!king) return 0;
  const opponent = opponentOf(owner);
  let safe = 0;
  for (let rowOffset = -1; rowOffset <= 1; rowOffset += 1) {
    for (let colOffset = -1; colOffset <= 1; colOffset += 1) {
      if (rowOffset === 0 && colOffset === 0) continue;
      const position = {
        row: king.row + rowOffset,
        col: king.col + colOffset,
      };
      if (!isInsideBoard(position)) continue;
      const occupant = board[position.row][position.col];
      if (occupant?.player === owner) continue;
      if (!isSquareAttackedBy(board, position, opponent)) safe += 1;
    }
  }
  return safe;
}

function countNearbyEnemyPieces(board: Board, owner: Player): number {
  const king = findKing(board, owner);
  if (!king) return 8;
  let enemies = 0;
  for (let row = 0; row < 9; row += 1) {
    for (let col = 0; col < 9; col += 1) {
      const piece = board[row][col];
      if (piece?.player === opponentOf(owner) && distance({ row, col }, king) <= 2) {
        enemies += 1;
      }
    }
  }
  return enemies;
}

function countSlidingLineThreats(board: Board, owner: Player): number {
  const king = findKing(board, owner);
  if (!king) return 4;
  const opponent = opponentOf(owner);
  let threats = 0;
  for (let row = 0; row < 9; row += 1) {
    for (let col = 0; col < 9; col += 1) {
      const piece = board[row][col];
      if (
        piece?.player !== opponent ||
        !['rook', 'bishop', 'lance'].includes(piece.type)
      ) continue;
      const attacksNearKing = getLegalMoves(board, { row, col }).some(
        (position) => distance(position, king) <= 1,
      );
      if (attacksNearKing) threats += 1;
    }
  }
  return threats;
}

export function evaluateKingSafety(board: Board, owner: Player): number {
  const king = findKing(board, owner);
  if (!king) return -10_000;
  const opponent = opponentOf(owner);
  let safety = 0;
  let adjacentDefenders = 0;
  let defendedSquares = 0;

  for (let rowOffset = -1; rowOffset <= 1; rowOffset += 1) {
    for (let colOffset = -1; colOffset <= 1; colOffset += 1) {
      if (rowOffset === 0 && colOffset === 0) continue;
      const position = {
        row: king.row + rowOffset,
        col: king.col + colOffset,
      };
      if (!isInsideBoard(position)) continue;
      const piece = board[position.row][position.col];
      if (
        piece?.player === owner &&
        (piece.type === 'gold' || piece.type === 'silver' || piece.promoted)
      ) adjacentDefenders += 1;
      if (isDefendedBy(board, position, owner)) defendedSquares += 1;
      if (isSquareAttackedBy(board, position, opponent)) safety -= 45;
    }
  }

  const safeEscapes = countSafeKingEscapes(board, owner);
  safety += adjacentDefenders * 120;
  safety += defendedSquares * 30;
  safety += safeEscapes * 55;
  if (safeEscapes <= 1) safety -= 220;
  safety -= countNearbyEnemyPieces(board, owner) * 140;
  safety -= countSlidingLineThreats(board, owner) * 180;
  if (isKingInDanger(board, owner)) safety -= 1000;
  return safety;
}

function positionKey(position: Position): string {
  return `${position.row},${position.col}`;
}

function createAttackMap(board: Board, attacker: Player): Set<string> {
  const attacked = new Set<string>();
  for (let row = 0; row < 9; row += 1) {
    for (let col = 0; col < 9; col += 1) {
      if (board[row][col]?.player !== attacker) continue;
      for (const target of getLegalMoves(board, { row, col })) {
        attacked.add(positionKey(target));
      }
    }
  }
  return attacked;
}

function evaluateKingWithAttackMaps(
  board: Board,
  owner: Player,
  ownAttacks: Set<string>,
  enemyAttacks: Set<string>,
): number {
  const king = findKing(board, owner);
  if (!king) return -1_000_000;
  let score = enemyAttacks.has(positionKey(king)) ? -12_000 : 0;
  let safeEscapes = 0;

  for (let rowOffset = -1; rowOffset <= 1; rowOffset += 1) {
    for (let colOffset = -1; colOffset <= 1; colOffset += 1) {
      if (rowOffset === 0 && colOffset === 0) continue;
      const position = {
        row: king.row + rowOffset,
        col: king.col + colOffset,
      };
      if (!isInsideBoard(position)) continue;
      const occupant = board[position.row][position.col];
      const enemyControls = enemyAttacks.has(positionKey(position));
      if (occupant?.player !== owner && !enemyControls) safeEscapes += 1;
      if (enemyControls) score -= 180;
      if (ownAttacks.has(positionKey(position))) score += 45;
      if (
        occupant?.player === owner &&
        (occupant.type === 'gold' || occupant.type === 'silver' || occupant.promoted)
      ) score += 320;
      if (occupant?.player === opponentOf(owner)) score -= 450;
    }
  }

  score += safeEscapes * 130;
  if (safeEscapes === 0) score -= 1_500;
  else if (safeEscapes === 1) score -= 600;
  return score;
}

/** CPU（後手）に有利な盤面ほど高い値を返す。 */
export function evaluateBoardForCpu(state: GameState): number {
  const goteAttacks = createAttackMap(state.board, 'gote');
  const senteAttacks = createAttackMap(state.board, 'sente');
  const goteKing = findKing(state.board, 'gote');
  const senteKing = findKing(state.board, 'sente');
  if (!goteKing) return -1_000_000;
  if (!senteKing) return 1_000_000;

  let score = 0;
  for (let row = 0; row < 9; row += 1) {
    for (let col = 0; col < 9; col += 1) {
      const piece = state.board[row][col];
      if (!piece || piece.type === 'king') continue;
      const value = boardPieceValue(piece);
      const sign = piece.player === 'gote' ? 1 : -1;
      score += value * sign;

      const position = { row, col };
      const enemyAttacks = piece.player === 'gote' ? senteAttacks : goteAttacks;
      if (enemyAttacks.has(positionKey(position))) {
        score -= sign * value * (isDefendedBy(state.board, position, piece.player) ? 0.18 : 0.55);
      }

      const enemyKing = piece.player === 'gote' ? senteKing : goteKing;
      if (distance(position, enemyKing) <= 2) {
        const pressureValue = Math.min(value, 700) * 0.16;
        score += sign * pressureValue;
      }
    }
  }

  for (const type of HAND_TYPES) {
    const value = BOARD_PIECE_VALUES[type] * 0.9;
    score += state.hands.gote[type] * value;
    score -= state.hands.sente[type] * value;
  }

  score += evaluateKingWithAttackMaps(
    state.board,
    'gote',
    goteAttacks,
    senteAttacks,
  );
  score -= evaluateKingWithAttackMaps(
    state.board,
    'sente',
    senteAttacks,
    goteAttacks,
  );

  for (let rowOffset = -1; rowOffset <= 1; rowOffset += 1) {
    for (let colOffset = -1; colOffset <= 1; colOffset += 1) {
      const position = {
        row: senteKing.row + rowOffset,
        col: senteKing.col + colOffset,
      };
      if (isInsideBoard(position) && goteAttacks.has(positionKey(position))) {
        score += 140;
      }
    }
  }

  score += (state.mana.gote - state.mana.sente) * 35;
  return score;
}

function opponentCanGiveCheckNext(board: Board, cpuOwner: Player): boolean {
  const opponent = opponentOf(cpuOwner);
  for (let row = 0; row < 9; row += 1) {
    for (let col = 0; col < 9; col += 1) {
      const piece = board[row][col];
      if (piece?.player !== opponent) continue;
      const from = { row, col };
      for (const to of getLegalMoves(board, from)) {
        const nextBoard = movePiece(board, from, to);
        if (
          !isKingInDanger(nextBoard, opponent) &&
          isKingInDanger(nextBoard, cpuOwner)
        ) return true;
        if (canPromote(piece, from, to)) {
          const promotedBoard = promotePiece(nextBoard, to);
          if (
            !isKingInDanger(promotedBoard, opponent) &&
            isKingInDanger(promotedBoard, cpuOwner)
          ) return true;
        }
      }
    }
  }
  return false;
}

function valuablePieceDanger(board: Board, owner: Player): number {
  const opponent = opponentOf(owner);
  let danger = 0;
  for (let row = 0; row < 9; row += 1) {
    for (let col = 0; col < 9; col += 1) {
      const piece = board[row][col];
      if (!piece || piece.player !== owner || pieceValue(piece) < 5) continue;
      const position = { row, col };
      if (!isSquareAttackedBy(board, position, opponent)) continue;
      danger += pieceValue(piece) * (isDefendedBy(board, position, owner) ? 0.35 : 1);
    }
  }
  return danger;
}

function countPiecesNearKing(
  state: GameState,
  player: Piece['player'],
  king: Position,
  radius: number,
): number {
  let count = 0;
  for (let row = 0; row < 9; row += 1) {
    for (let col = 0; col < 9; col += 1) {
      const piece = state.board[row][col];
      if (
        piece?.player === player &&
        piece.type !== 'king' &&
        distance({ row, col }, king) <= radius
      ) count += 1;
    }
  }
  return count;
}

function countKingDefenders(state: GameState, player: Piece['player']): number {
  const king = findKing(state.board, player);
  if (!king) return 0;
  return countPiecesNearKing(state, player, king, 1);
}

function countKingDangerSquares(state: GameState): number {
  const king = findKing(state.board, 'gote');
  if (!king) return 8;
  let danger = 0;
  for (let rowOffset = -1; rowOffset <= 1; rowOffset += 1) {
    for (let colOffset = -1; colOffset <= 1; colOffset += 1) {
      const position = {
        row: king.row + rowOffset,
        col: king.col + colOffset,
      };
      if (
        position.row >= 0 &&
        position.row < 9 &&
        position.col >= 0 &&
        position.col < 9 &&
        isSquareAttackedBy(state.board, position, 'sente')
      ) danger += 1;
    }
  }
  return danger;
}

function chooseStrategy(
  state: GameState,
  kingWasInDanger: boolean,
  beforeSafety: number,
  checkWasAvailable: boolean,
  beforeValuableDanger: number,
  attackMode: boolean,
): CpuStrategy {
  if (
    kingWasInDanger ||
    countKingDangerSquares(state) >= 2 ||
    beforeSafety < 150 ||
    checkWasAvailable ||
    beforeValuableDanger >= 8
  ) {
    return 'defendKing';
  }
  if (state.mana.gote < CPU_RESERVE_MANA) return 'saveMana';
  if (attackMode) return 'attackKing';

  const senteKing = findKing(state.board, 'sente');
  if (
    senteKing &&
    countPiecesNearKing(state, 'gote', senteKing, 3) >= 2
  ) return 'attackKing';
  return 'developPieces';
}

function isCpuAttackMode(
  state: GameState,
  now: number,
  activity: CpuStalemateState | undefined,
  kingSafety: number,
  valuableDanger: number,
): boolean {
  if (
    state.mana.gote < CPU_ATTACK_MODE_MANA_THRESHOLD ||
    kingSafety < 150 ||
    valuableDanger >= 8 ||
    isKingInDanger(state.board, 'gote')
  ) return false;

  const manaAdvantage = state.mana.gote - state.mana.sente;
  const boardPressure = evaluatePressureOnPlayerKing(state);
  const highMana = state.mana.gote >= CPU_HIGH_MANA_THRESHOLD;
  const preparedAttack = boardPressure >= 1_100 && manaAdvantage >= -2;
  if (highMana || preparedAttack || manaAdvantage >= 2) return true;
  if (!activity || manaAdvantage <= -PLAYER_MANA_ADVANTAGE_RISK_THRESHOLD) {
    return false;
  }
  const quietSince = Math.max(activity.lastCpuActionAt, activity.lastPlayerActionAt);
  return (
    now - quietSince >= CPU_STALEMATE_MS ||
    activity.passiveThinkCount >= Math.ceil(CPU_STALEMATE_MS / CPU_THINK_INTERVAL_MS)
  );
}

function slidingMobility(state: GameState): number {
  let mobility = 0;
  for (let row = 0; row < 9; row += 1) {
    for (let col = 0; col < 9; col += 1) {
      const piece = state.board[row][col];
      if (
        piece?.player === 'gote' &&
        (piece.type === 'rook' || piece.type === 'bishop')
      ) mobility += getLegalMoves(state.board, { row, col }).length;
    }
  }
  return mobility;
}

function isRelevantDropSquare(
  state: GameState,
  position: Position,
  kingWasInDanger: boolean,
): boolean {
  if (kingWasInDanger) return true;
  const senteKing = findKing(state.board, 'sente');
  const goteKing = findKing(state.board, 'gote');
  if (
    (senteKing && distance(position, senteKing) <= 2) ||
    (goteKing && distance(position, goteKing) <= 3)
  ) {
    return true;
  }

  for (let row = 0; row < 9; row += 1) {
    for (let col = 0; col < 9; col += 1) {
      const piece = state.board[row][col];
      if (
        piece?.player === 'sente' &&
        pieceValue(piece) >= 6 &&
        distance(position, { row, col }) <= 1
      ) {
        return true;
      }
    }
  }
  return false;
}

function createRawCandidates(
  state: GameState,
  now: number,
  kingWasInDanger: boolean,
): RawCandidate[] {
  const candidates: RawCandidate[] = [];
  for (let row = 0; row < 9; row += 1) {
    for (let col = 0; col < 9; col += 1) {
      const piece = state.board[row][col];
      if (
        !piece ||
        piece.player !== 'gote' ||
        getPieceCooldownUntil(piece, state.cooldownUntil.gote) > now ||
        state.mana.gote < getPieceManaCost(piece)
      ) continue;

      const from = { row, col };
      for (const to of getLegalMoves(state.board, from)) {
        const promotes = canPromote(piece, from, to);
        candidates.push({
          action: { kind: 'move', from, to, promote: promotes },
          captured: state.board[to.row][to.col],
          movingPiece: piece,
          promotes,
        });
      }
    }
  }

  if (state.cooldownUntil.gote > now) return candidates;
  for (const type of HAND_TYPES) {
    if (
      state.hands.gote[type] <= 0 ||
      state.mana.gote < getHandPieceManaCost(type)
    ) continue;

    for (const position of getLegalDrops(state.board, type, 'gote')) {
      if (!isRelevantDropSquare(state, position, kingWasInDanger)) continue;
      candidates.push({
        action: { kind: 'drop', player: 'gote', position, type },
        captured: null,
        movingPiece: { type, player: 'gote' },
        promotes: false,
      });
    }
  }
  return candidates;
}

function countKingPressure(state: GameState): number {
  const king = findKing(state.board, 'sente');
  if (!king) return 8;
  let attacked = 0;
  for (let rowOffset = -1; rowOffset <= 1; rowOffset += 1) {
    for (let colOffset = -1; colOffset <= 1; colOffset += 1) {
      if (rowOffset === 0 && colOffset === 0) continue;
      const position = {
        row: king.row + rowOffset,
        col: king.col + colOffset,
      };
      if (
        position.row >= 0 &&
        position.row < 9 &&
        position.col >= 0 &&
        position.col < 9 &&
        isSquareAttackedBy(state.board, position, 'gote')
      ) attacked += 1;
    }
  }
  return attacked;
}

function countAttackLinesTowardPlayerKing(state: GameState): number {
  const king = findKing(state.board, 'sente');
  if (!king) return 8;
  let lines = 0;
  for (let row = 0; row < 9; row += 1) {
    for (let col = 0; col < 9; col += 1) {
      const piece = state.board[row][col];
      if (
        piece?.player !== 'gote' ||
        !['rook', 'bishop', 'lance'].includes(piece.type)
      ) continue;
      if (getLegalMoves(state.board, { row, col }).some(
        (target) => distance(target, king) <= 1,
      )) lines += 1;
    }
  }
  return lines;
}

export function evaluatePressureOnPlayerKing(state: GameState): number {
  const king = findKing(state.board, 'sente');
  if (!king) return 100_000;
  let pressure = countKingPressure(state) * 350;
  pressure += (8 - countSafeKingEscapes(state.board, 'sente')) * 180;
  pressure += countAttackLinesTowardPlayerKing(state) * 300;

  for (let row = 0; row < 9; row += 1) {
    for (let col = 0; col < 9; col += 1) {
      const piece = state.board[row][col];
      if (!piece || piece.player !== 'gote' || piece.type === 'king') continue;
      const position = { row, col };
      const kingDistance = distance(position, king);
      if (kingDistance > 3) continue;
      const defended = isDefendedBy(state.board, position, 'gote');
      pressure += Math.max(0, 4 - kingDistance) * (defended ? 170 : 80);
      if (piece.promoted || piece.type === 'gold' || piece.type === 'silver') {
        pressure += defended ? 220 : 80;
      }
    }
  }
  return pressure;
}

function capturesPlayerKingDefender(
  candidate: RawCandidate,
  playerKing: Position | null,
): boolean {
  if (!candidate.captured || !playerKing) return false;
  return (
    candidate.captured.player === 'sente' &&
    distance(
      candidate.action.kind === 'move' ? candidate.action.to : candidate.action.position,
      playerKing,
    ) <= 2
  );
}

function attackerDistanceGain(
  candidate: RawCandidate,
  playerKing: Position | null,
): number {
  if (!playerKing || candidate.movingPiece.type === 'king') return 0;
  const destination = candidate.action.kind === 'move'
    ? candidate.action.to
    : candidate.action.position;
  if (candidate.action.kind === 'drop') {
    return Math.max(0, 5 - distance(destination, playerKing));
  }
  return Math.max(
    0,
    distance(candidate.action.from, playerKing) - distance(destination, playerKing),
  );
}

function threatensValuablePiece(state: GameState, action: GameAction): boolean {
  const position = action.kind === 'move' ? action.to : action.position;
  return getLegalMoves(state.board, position).some((target) => {
    const piece = state.board[target.row][target.col];
    return piece?.player === 'sente' && pieceValue(piece) >= 6;
  });
}

function reversesRecentMove(
  action: GameAction,
  history: CpuMoveHistory,
): boolean {
  if (action.kind !== 'move') return false;
  const previous = history[history.length - 1];
  return Boolean(
    previous?.kind === 'move' &&
      previous.from.row === action.to.row &&
      previous.from.col === action.to.col &&
      previous.to.row === action.from.row &&
      previous.to.col === action.from.col,
  );
}

function isRecentPawnMove(
  state: GameState,
  action: GameAction | undefined,
): action is Extract<GameAction, { kind: 'move' }> {
  if (!action || action.kind !== 'move') return false;
  const piece = state.board[action.to.row]?.[action.to.col];
  return piece?.player === 'gote' && piece.type === 'pawn' && !piece.promoted;
}

function isPassivePawnAction(
  stateBefore: GameState,
  candidate: RawCandidate,
  givesCheck: boolean,
): boolean {
  if (
    candidate.movingPiece.type !== 'pawn' ||
    candidate.captured ||
    candidate.promotes ||
    givesCheck
  ) return false;

  const destination = candidate.action.kind === 'move'
    ? candidate.action.to
    : candidate.action.position;
  const senteKing = findKing(stateBefore.board, 'sente');
  const goteKing = findKing(stateBefore.board, 'gote');
  const nearPromotion = destination.row >= 5;
  const pressuresKing = Boolean(senteKing && distance(destination, senteKing) <= 3);
  const defendsKing = Boolean(goteKing && distance(destination, goteKing) <= 2);
  const nearBattle = destination.row >= 3 && destination.col >= 2 && destination.col <= 6;
  return !nearPromotion && !pressuresKing && !defendsKing && !nearBattle;
}

function scoreCandidate(
  stateBefore: GameState,
  stateAfter: GameState,
  candidate: RawCandidate,
  kingWasInDanger: boolean,
  history: CpuMoveHistory,
  context: CpuEvaluationContext,
): CpuCandidate {
  const givesCheck = isKingInDanger(stateAfter.board, 'sente');
  const strategy = context.strategy;
  const destination = candidate.action.kind === 'move'
    ? candidate.action.to
    : candidate.action.position;
  const movedPiece = stateAfter.board[destination.row][destination.col];
  const hanging = Boolean(
    movedPiece && isSquareAttackedBy(stateAfter.board, destination, 'sente'),
  );
  const capturedValue = pieceValue(candidate.captured);
  const passivePawn = isPassivePawnAction(stateBefore, candidate, givesCheck);
  const afterSafety = evaluateKingSafety(stateAfter.board, 'gote');
  const safetyDelta = afterSafety - context.beforeSafety;
  const pressureGain = countKingPressure(stateAfter) - countKingPressure(stateBefore);
  const escapeReduction = Math.max(
    0,
    countSafeKingEscapes(stateBefore.board, 'sente') -
      countSafeKingEscapes(stateAfter.board, 'sente'),
  );
  const attackLineGain = Math.max(
    0,
    countAttackLinesTowardPlayerKing(stateAfter) -
      countAttackLinesTowardPlayerKing(stateBefore),
  );
  const senteKing = findKing(stateBefore.board, 'sente');
  const distanceGain = attackerDistanceGain(candidate, senteKing);
  const attackPressureGain = Math.max(
    0,
    evaluatePressureOnPlayerKing(stateAfter) -
      evaluatePressureOnPlayerKing(stateBefore),
  );
  const destinationDistance = senteKing ? distance(destination, senteKing) : 9;
  const movedPieceIsDefended = Boolean(
    movedPiece && isDefendedBy(stateAfter.board, destination, 'gote'),
  );
  const createsSafeOutpost = Boolean(
    movedPiece &&
    movedPiece.type !== 'king' &&
    destinationDistance <= 3 &&
    movedPieceIsDefended &&
    !hanging,
  );
  const defenderCapture = capturesPlayerKingDefender(candidate, senteKing);
  const manaCost = candidate.action.kind === 'drop'
    ? getHandPieceManaCost(candidate.action.type)
    : getPieceManaCost(candidate.movingPiece);
  const manaAdvantage = stateBefore.mana.gote - stateBefore.mana.sente;
  const playerHasCounterMana = stateBefore.mana.sente >= 4;
  const playerManaAdvantage = -manaAdvantage;
  const valuableDangerDelta =
    valuablePieceDanger(stateAfter.board, 'gote') -
    context.beforeValuableDanger;
  let score = Math.random() * 5;

  if (kingWasInDanger) score += DEFENSE_SCORE;
  if (givesCheck) {
    score += candidate.action.kind === 'drop' ? DROP_CHECK_SCORE : CHECK_SCORE;
  }
  score += capturedValue * CAPTURE_MULTIPLIER;
  if (candidate.promotes) score += PROMOTION_SCORE;
  score += countKingPressure(stateAfter) * KING_PRESSURE_SCORE;
  if (pressureGain > 0) score += pressureGain * 260;
  score += escapeReduction * PLAYER_KING_ESCAPE_REDUCTION_SCORE;
  score += attackLineGain * OPEN_ATTACK_LINE_SCORE;
  score += attackPressureGain * PRESSURE_DELTA_SCORE;
  if (createsSafeOutpost) score += SAFE_OUTPOST_SCORE;
  if (defenderCapture) score += PLAYER_KING_DEFENDER_CAPTURE_BONUS;
  score += safetyDelta * KING_SAFETY_MULTIPLIER;
  score -= valuableDangerDelta * VALUABLE_PIECE_DANGER_MULTIPLIER;

  if (context.checkWasAvailable && afterSafety > context.beforeSafety) score += 600;

  if (passivePawn) {
    score -= candidate.action.kind === 'drop'
      ? CPU_PASSIVE_PAWN_DROP_PENALTY
      : CPU_PASSIVE_PAWN_PUSH_PENALTY;
    if (stateBefore.mana.gote < CPU_RESERVE_MANA) {
      score -= LOW_MANA_PAWN_PENALTY;
    }
  }

  if (senteKing && candidate.movingPiece.type !== 'king') {
    score += Math.max(0, 8 - distance(destination, senteKing)) * 20;
  }
  if (
    candidate.action.kind === 'drop' &&
    threatensValuablePiece(stateAfter, candidate.action)
  ) score += DROP_THREAT_SCORE;

  const mobilityGain = slidingMobility(stateAfter) - slidingMobility(stateBefore);
  if (mobilityGain > 0) score += Math.min(150, mobilityGain * 30);

  if (strategy === 'developPieces' && candidate.action.kind === 'move') {
    const advance = candidate.action.to.row - candidate.action.from.row;
    if (candidate.movingPiece.type === 'silver' && advance > 0) score += 120;
    if (candidate.movingPiece.type === 'gold' && advance > 0) score += 80;
    if (
      candidate.movingPiece.type === 'rook' ||
      candidate.movingPiece.type === 'bishop'
    ) score += Math.min(150, getLegalMoves(stateAfter.board, destination).length * 15);
  }

  if (strategy === 'attackKing' && senteKing) {
    const kingDistance = distance(destination, senteKing);
    if (kingDistance <= 1) score += 900;
    else if (kingDistance <= 2) score += 650;
    else if (kingDistance <= 4 && !hanging) score += 220;
    if (candidate.action.kind === 'drop' && kingDistance <= 3) score += 650;
    if (
      ['rook', 'bishop'].includes(candidate.movingPiece.type) &&
      !hanging
    ) {
      score += 260;
      score += Math.min(360, getLegalMoves(stateAfter.board, destination).length * 24);
      if (candidate.movingPiece.promoted && kingDistance <= 3) score += 500;
    }
    if (
      ['gold', 'silver'].includes(candidate.movingPiece.type) ||
      (candidate.movingPiece.type === 'pawn' && candidate.movingPiece.promoted)
    ) {
      if (kingDistance <= 3 && !hanging) score += 380;
    }
    if (candidate.movingPiece.type === 'knight' && kingDistance <= 4) score += 180;
    if (pressureGain > 0) score += pressureGain * 240;
    if (distanceGain > 0 && !hanging) {
      const attackingPiece =
        candidate.movingPiece.type === 'silver' ||
        candidate.movingPiece.type === 'gold' ||
        candidate.movingPiece.promoted;
      score += distanceGain * (attackingPiece ? ADVANCE_ATTACKER_SCORE : 220);
    }
    if (
      candidate.movingPiece.type === 'silver' &&
      destination.col >= 2 && destination.col <= 6 &&
      !hanging
    ) score += 300;
  }

  if (context.attackMode && strategy !== 'defendKing') {
    if (!passivePawn && safetyDelta >= -40) score += 180;
    if (stateBefore.mana.gote >= 6 && !passivePawn) score += 120;
    if (stateBefore.mana.gote >= 8 && !passivePawn) score += 160;
    if (mobilityGain > 0) score += Math.min(280, mobilityGain * 35);
    if (passivePawn && mobilityGain <= 0 && pressureGain <= 0) score -= 220;
  }

  const attackValue =
    (givesCheck ? 1_600 : 0) +
    pressureGain * 500 +
    escapeReduction * 700 +
    attackLineGain * 550 +
    Math.min(1_200, attackPressureGain) +
    (createsSafeOutpost ? 900 : 0) +
    (defenderCapture ? 900 : 0) +
    capturedValue * 80;
  if (attackValue > 0) {
    score += Math.min(650, (attackValue / Math.max(1, manaCost)) * 0.35);
  }
  if (manaAdvantage > 0 && attackValue > 0) {
    score += Math.min(
      CPU_MANA_ADVANTAGE_ATTACK_BONUS,
      manaAdvantage * 90,
    );
  }
  if (
    stateBefore.mana.gote >= CPU_HIGH_MANA_THRESHOLD &&
    attackValue > 0 &&
    safetyDelta >= -40 &&
    !hanging
  ) score += 450;

  const isHighValueAttacker = Boolean(
    movedPiece && boardPieceValue(movedPiece) >= 500,
  );
  if (
    isHighValueAttacker &&
    playerHasCounterMana &&
    !createsSafeOutpost &&
    (hanging || destinationDistance <= 3)
  ) score -= HIGH_VALUE_OVEREXTEND_PENALTY;
  if (
    playerManaAdvantage >= PLAYER_MANA_ADVANTAGE_RISK_THRESHOLD &&
    isHighValueAttacker &&
    !createsSafeOutpost
  ) score -= HIGH_VALUE_OVEREXTEND_PENALTY;

  if (strategy === 'defendKing') {
    const defenderGain =
      countKingDefenders(stateAfter, 'gote') -
      countKingDefenders(stateBefore, 'gote');
    if (defenderGain > 0) score += defenderGain * 600;
    if (candidate.movingPiece.type === 'king') score += 3000;
    if (candidate.captured && capturedValue >= 5) score += 1500;
    if (safetyDelta > 0) score += Math.min(1200, safetyDelta * 2);
    if (
      candidate.action.kind === 'drop' &&
      (candidate.movingPiece.type === 'gold' || candidate.movingPiece.type === 'silver')
    ) {
      const goteKing = findKing(stateAfter.board, 'gote');
      if (goteKing && distance(destination, goteKing) <= 1) score += 800;
    }
    if (
      candidate.action.kind === 'drop' &&
      candidate.movingPiece.type === 'pawn' &&
      safetyDelta > 0
    ) score += 600;
  }

  if (
    stateBefore.mana.gote >= 4 &&
    (candidate.movingPiece.type === 'rook' || candidate.movingPiece.type === 'bishop')
  ) score += 150;
  if (
    stateBefore.mana.gote >= 3 &&
    (candidate.movingPiece.type === 'gold' || candidate.movingPiece.type === 'silver')
  ) score += 100;

  const sacrificeIsUseful =
    givesCheck || kingWasInDanger || capturedValue >= 6;
  if (hanging && !sacrificeIsUseful) {
    score -= pieceValue(movedPiece) * HANGING_PENALTY_MULTIPLIER;
  }

  if (candidate.action.kind === 'move') {
    score += (candidate.action.to.row - candidate.action.from.row) * 5;
    if (candidate.movingPiece.type === 'king' && !kingWasInDanger) {
      score -= IDLE_KING_MOVE_PENALTY;
      score -= (candidate.action.to.row / 8) * KING_APPROACH_PENALTY;
      if (safetyDelta <= 0) score -= 1200;
    }
    if (
      !kingWasInDanger &&
      (candidate.movingPiece.type === 'gold' || candidate.movingPiece.type === 'silver')
    ) {
      const goteKing = findKing(stateBefore.board, 'gote');
      if (
        goteKing &&
        distance(candidate.action.from, goteKing) <= 1 &&
        distance(candidate.action.to, goteKing) > 1
      ) score -= safetyDelta < 0 ? 900 : 500;
    }
  }
  if (reversesRecentMove(candidate.action, history)) {
    score -= REVERSE_MOVE_PENALTY;
  }
  if (passivePawn && candidate.action.kind === 'move') {
    const candidateFile = candidate.action.to.col;
    const recentPawnMoves = history
      .slice(-3)
      .filter((action) => isRecentPawnMove(stateBefore, action));
    if (isRecentPawnMove(stateBefore, history[history.length - 1])) {
      score -= CPU_REPEATED_PAWN_PUSH_PENALTY;
    }
    if (recentPawnMoves.length >= 2) {
      score -= CPU_REPEATED_PAWN_PUSH_PENALTY;
    }
    if (
      recentPawnMoves.some((action) => action.to.col === candidateFile)
    ) score -= CPU_REPEATED_PAWN_PUSH_PENALTY;
  }

  return {
    ...candidate,
    attackLineGain,
    attackerDistanceGain: distanceGain,
    attackPressureGain,
    attackValue,
    createsSafeOutpost,
    defenderCapture,
    escapeReduction,
    givesCheck,
    resolvesDanger: kingWasInDanger,
    score,
    safetyDelta,
    stateAfter,
    strategy,
  };
}

function createSafeCandidates(
  state: GameState,
  now: number,
  history: CpuMoveHistory,
  activity?: CpuStalemateState,
): CpuCandidate[] {
  const kingWasInDanger = isKingInDanger(state.board, 'gote');
  const beforeSafety = evaluateKingSafety(state.board, 'gote');
  const checkWasAvailable = opponentCanGiveCheckNext(state.board, 'gote');
  const beforeValuableDanger = valuablePieceDanger(state.board, 'gote');
  const attackMode = isCpuAttackMode(
    state,
    now,
    activity,
    beforeSafety,
    beforeValuableDanger,
  );
  const context: CpuEvaluationContext = {
    attackMode,
    beforeSafety,
    beforeValuableDanger,
    checkWasAvailable,
    strategy: chooseStrategy(
      state,
      kingWasInDanger,
      beforeSafety,
      checkWasAvailable,
      beforeValuableDanger,
      attackMode,
    ),
  };
  return createRawCandidates(state, now, kingWasInDanger).flatMap((candidate) => {
    const result = resolveGameAction(state, candidate.action, now);
    if (!result.success || isKingInDanger(result.state.board, 'gote')) return [];
    const scored = scoreCandidate(
      state,
      result.state,
      candidate,
      kingWasInDanger,
      history,
      context,
    );
    if (
      candidate.movingPiece.type === 'king' &&
      !kingWasInDanger &&
      scored.safetyDelta < CPU_KING_MOVE_SAFETY_THRESHOLD
    ) return [];
    return [scored];
  });
}

type HumanReply = {
  priority: number;
  stateAfter: GameState;
};

function isRelevantHumanDrop(
  state: GameState,
  type: HandPieceType,
  position: Position,
): boolean {
  if (type === 'rook' || type === 'bishop' || type === 'lance') return true;
  const goteKing = findKing(state.board, 'gote');
  const senteKing = findKing(state.board, 'sente');
  if (
    (goteKing && distance(position, goteKing) <= 3) ||
    (senteKing && distance(position, senteKing) <= 2)
  ) return true;

  return getLegalMoves(
    state.board.map((row, rowIndex) => row.map((piece, colIndex) =>
      rowIndex === position.row && colIndex === position.col
        ? { type, player: 'sente' as const }
        : piece,
    )),
    position,
  ).some((target) => {
    const piece = state.board[target.row][target.col];
    return piece?.player === 'gote' && boardPieceValue(piece) >= 500;
  });
}

function createHumanReplies(state: GameState, now: number): HumanReply[] {
  const replies: HumanReply[] = [];
  const stateAtReplyTime: GameState = {
    ...state,
    cooldownUntil: { ...state.cooldownUntil, sente: now },
  };

  const addReply = (action: GameAction, captured: Piece | null, promotes: boolean) => {
    const result = resolveGameAction(stateAtReplyTime, action, now);
    if (!result.success || isKingInDanger(result.state.board, 'sente')) return;
    const givesCheck = isKingInDanger(result.state.board, 'gote');
    const destination = action.kind === 'move' ? action.to : action.position;
    const goteKing = findKing(result.state.board, 'gote');
    let priority = boardPieceValue(captured ?? { type: 'pawn', player: 'gote' }) - 100;
    if (!captured) priority = 0;
    if (captured?.type === 'king') priority += 1_000_000;
    if (givesCheck) priority += 12_000;
    if (promotes) priority += 700;
    if (goteKing) priority += Math.max(0, 4 - distance(destination, goteKing)) * 220;
    replies.push({ priority, stateAfter: result.state });
  };

  for (let row = 0; row < 9; row += 1) {
    for (let col = 0; col < 9; col += 1) {
      const piece = state.board[row][col];
      if (!piece || piece.player !== 'sente') continue;
      const from = { row, col };
      for (const to of getLegalMoves(state.board, from)) {
        const promotes = canPromote(piece, from, to);
        addReply(
          { kind: 'move', from, to, promote: promotes },
          state.board[to.row][to.col],
          promotes,
        );
      }
    }
  }

  for (const type of HAND_TYPES) {
    if (
      state.hands.sente[type] <= 0 ||
      state.mana.sente < getHandPieceManaCost(type)
    ) continue;
    for (const position of getLegalDrops(state.board, type, 'sente')) {
      if (!isRelevantHumanDrop(state, type, position)) continue;
      addReply({ kind: 'drop', player: 'sente', position, type }, null, false);
    }
  }

  return replies
    .sort((left, right) => right.priority - left.priority)
    .slice(0, HUMAN_MAX_REPLY_MOVES);
}

function addReplySearchScores(
  state: GameState,
  now: number,
  candidates: CpuCandidate[],
): CpuCandidate[] {
  const beforeScore = evaluateBoardForCpu(state);
  return [...candidates]
    .sort((left, right) => right.score - left.score)
    .slice(0, CPU_MAX_CANDIDATE_MOVES)
    .map((candidate) => {
      const afterScore = evaluateBoardForCpu(candidate.stateAfter);
      const replies = createHumanReplies(candidate.stateAfter, now);
      let worstReplyScore = afterScore;
      for (const reply of replies) {
        worstReplyScore = Math.min(
          worstReplyScore,
          evaluateBoardForCpu(reply.stateAfter),
        );
      }

      return {
        ...candidate,
        score:
          candidate.score +
          (afterScore - beforeScore) * 0.8 +
          (worstReplyScore - afterScore) *
            (state.mana.sente >= 4 ? 1.15 : 0.95),
      };
    });
}

function chooseFromTop(candidates: CpuCandidate[]): CpuCandidate | null {
  if (candidates.length === 0) return null;
  const sorted = [...candidates].sort((left, right) => right.score - left.score);
  const bestScore = sorted[0].score;
  const top = sorted
    .filter((candidate) => bestScore - candidate.score <= CPU_SCORE_DROP_TOLERANCE)
    .slice(0, CPU_RANDOM_TOP_N);
  const totalWeight = top.reduce(
    (sum, _candidate, index) => sum + top.length - index,
    0,
  );
  let roll = Math.random() * totalWeight;
  for (let index = 0; index < top.length; index += 1) {
    roll -= top.length - index;
    if (roll <= 0) return top[index];
  }
  return top[0];
}

function getReason(candidate: CpuCandidate): CpuDecisionReason {
  if (candidate.captured?.type === 'king') return 'win';
  if (candidate.resolvesDanger) {
    if (candidate.movingPiece.type === 'king') return 'kingEscape';
    if (candidate.captured) return 'captureAttacker';
    return 'blockAttack';
  }
  if (candidate.givesCheck) return 'check';
  if (candidate.defenderCapture) return 'stripKingDefender';
  if (candidate.captured) return 'capture';
  if (candidate.createsSafeOutpost) return 'createAttackOutpost';
  if (candidate.escapeReduction > 0) return 'attackKingArea';
  if (candidate.attackLineGain > 0) return 'openAttackLine';
  if (candidate.attackerDistanceGain > 0) return 'advanceAttacker';
  if (candidate.promotes) return 'promote';
  if (
    candidate.action.kind === 'move' &&
    candidate.action.to.row > candidate.action.from.row
  ) return 'advance';
  return 'normal';
}

export function chooseCpuAction(
  state: GameState,
  now: number,
  history: CpuMoveHistory = [],
  activity?: CpuStalemateState,
): CpuDecision | null {
  if (state.winner) return null;
  const attackMode = isCpuAttackMode(
    state,
    now,
    activity,
    evaluateKingSafety(state.board, 'gote'),
    valuablePieceDanger(state.board, 'gote'),
  );
  const candidates = addReplySearchScores(
    state,
    now,
    createSafeCandidates(state, now, history, activity),
  );
  const winning = chooseFromTop(
    candidates.filter((candidate) => candidate.captured?.type === 'king'),
  );
  const minimumScore = attackMode
    ? CPU_MIN_ACTION_SCORE * 0.6
    : CPU_MIN_ACTION_SCORE;
  const actionable = candidates.filter((candidate) =>
    candidate.score >= minimumScore ||
    candidate.resolvesDanger ||
    candidate.givesCheck ||
    Boolean(candidate.captured) ||
    candidate.promotes ||
    candidate.safetyDelta >= 100,
  );
  const attackCandidates = actionable.filter((candidate) =>
    candidate.givesCheck ||
    candidate.attackPressureGain > 0 ||
    candidate.escapeReduction > 0 ||
    candidate.attackLineGain > 0 ||
    candidate.attackerDistanceGain > 0 ||
    Boolean(candidate.captured) ||
    candidate.promotes,
  );
  const lowRiskPressureCandidates = attackCandidates.filter((candidate) =>
    candidate.safetyDelta >= -40 &&
    (
      candidate.createsSafeOutpost ||
      candidate.attackLineGain > 0 ||
      candidate.attackPressureGain > 0 ||
      candidate.escapeReduction > 0
    ),
  );
  const selected = winning ?? chooseFromTop(
    attackMode && state.mana.gote >= CPU_HIGH_MANA_THRESHOLD &&
      lowRiskPressureCandidates.length > 0
      ? lowRiskPressureCandidates
      : attackMode && attackCandidates.length > 0
        ? attackCandidates
      : actionable,
  );
  return selected
    ? {
        action: selected.action,
        reason: getReason(selected),
        score: selected.score,
      }
    : null;
}
