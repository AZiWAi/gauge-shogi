import type {
  Board,
  ActionBlockReason,
  HandPieceType,
  Piece,
  PieceType,
  Player,
  Position,
} from "@/types/shogi";

export const MAX_MANA = 10;
export const MANA_REGEN_INTERVAL_MS = 1670;
export const ACTION_COOLDOWN_MS = 1200;

const PIECE_MANA_COSTS: Record<PieceType, number> = {
  pawn: 1,
  knight: 2,
  lance: 2,
  king: 1,
  gold: 3,
  silver: 3,
  rook: 4,
  bishop: 4,
};

export function getPieceManaCost(piece: Piece): number {
  return PIECE_MANA_COSTS[piece.type];
}

export function getPieceCooldownUntil(
  piece: Piece,
  cooldownUntil: number,
): number {
  return piece.type === "king" ? 0 : cooldownUntil;
}

export function getHandPieceManaCost(type: HandPieceType): number {
  return PIECE_MANA_COSTS[type];
}

type ActionAvailability = {
  cooldownUntil: number;
  cost: number;
  isGameOver: boolean;
  isValid: boolean;
  mana: number;
  now: number;
};

export function getActionBlockReason({
  cooldownUntil,
  cost,
  isGameOver,
  isValid,
  mana,
  now,
}: ActionAvailability): ActionBlockReason | null {
  if (isGameOver) {
    return "gameOver";
  }

  if (cooldownUntil > now) {
    return "cooldown";
  }

  if (mana < cost) {
    return "mana";
  }

  if (!isValid) {
    return "invalid";
  }

  return null;
}

type Direction = readonly [row: number, col: number];

const KING_DIRECTIONS: Direction[] = [
  [-1, -1], [-1, 0], [-1, 1],
  [0, -1], [0, 1],
  [1, -1], [1, 0], [1, 1],
];

const ROOK_DIRECTIONS: Direction[] = [
  [-1, 0], [1, 0], [0, -1], [0, 1],
];

const BISHOP_DIRECTIONS: Direction[] = [
  [-1, -1], [-1, 1], [1, -1], [1, 1],
];

const PROMOTABLE_PIECES: PieceType[] = [
  "pawn",
  "lance",
  "knight",
  "silver",
  "bishop",
  "rook",
];

export function isInsideBoard(row: number, col: number): boolean {
  return row >= 0 && row < 9 && col >= 0 && col < 9;
}

function orientDirections(
  directions: Direction[],
  piece: Piece,
): Direction[] {
  const forward = piece.player === "sente" ? 1 : -1;

  return directions.map(([row, col]) => [row * forward, col]);
}

function getStepDirections(piece: Piece): Direction[] {
  if (
    piece.promoted &&
    ["pawn", "lance", "knight", "silver"].includes(piece.type)
  ) {
    return orientDirections(
      [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, 0]],
      piece,
    );
  }

  if (piece.promoted && piece.type === "bishop") {
    return ROOK_DIRECTIONS;
  }

  if (piece.promoted && piece.type === "rook") {
    return BISHOP_DIRECTIONS;
  }

  switch (piece.type) {
    case "king":
      return KING_DIRECTIONS;
    case "gold":
      return orientDirections(
        [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, 0]],
        piece,
      );
    case "silver":
      return orientDirections(
        [[-1, -1], [-1, 0], [-1, 1], [1, -1], [1, 1]],
        piece,
      );
    case "knight":
      return orientDirections([[-2, -1], [-2, 1]], piece);
    case "pawn":
      return orientDirections([[-1, 0]], piece);
    default:
      return [];
  }
}

function getSlidingDirections(piece: Piece): Direction[] {
  if (
    piece.promoted &&
    ["pawn", "lance", "knight", "silver"].includes(piece.type)
  ) {
    return [];
  }

  switch (piece.type) {
    case "rook":
      return ROOK_DIRECTIONS;
    case "bishop":
      return BISHOP_DIRECTIONS;
    case "lance":
      return orientDirections([[-1, 0]], piece);
    default:
      return [];
  }
}

function isInPromotionZone(player: Piece["player"], row: number): boolean {
  return player === "sente" ? row <= 2 : row >= 6;
}

export function canPromote(
  piece: Piece,
  from: Position,
  to: Position,
): boolean {
  return (
    !piece.promoted &&
    PROMOTABLE_PIECES.includes(piece.type) &&
    (isInPromotionZone(piece.player, from.row) ||
      isInPromotionZone(piece.player, to.row))
  );
}

export function mustPromote(piece: Piece, to: Position): boolean {
  if (piece.promoted) {
    return false;
  }

  const lastRank = piece.player === "sente" ? 0 : 8;
  const secondLastRank = piece.player === "sente" ? 1 : 7;

  if (piece.type === "pawn" || piece.type === "lance") {
    return to.row === lastRank;
  }

  return (
    piece.type === "knight" &&
    (to.row === lastRank || to.row === secondLastRank)
  );
}

export function promotePiece(board: Board, position: Position): Board {
  const piece = board[position.row]?.[position.col];

  if (!piece || piece.promoted || !PROMOTABLE_PIECES.includes(piece.type)) {
    return board;
  }

  const nextBoard = board.map((row) => [...row]);
  nextBoard[position.row][position.col] = { ...piece, promoted: true };
  return nextBoard;
}

function hasUnpromotedPawnInFile(
  board: Board,
  player: Player,
  col: number,
): boolean {
  return board.some((row) => {
    const piece = row[col];
    return (
      piece?.player === player &&
      piece.type === "pawn" &&
      !piece.promoted
    );
  });
}

export type DropViolation =
  | "outside-board"
  | "occupied"
  | "dead-rank"
  | "nifu";

export function getDropViolation(
  board: Board,
  type: HandPieceType,
  player: Player,
  position: Position,
): DropViolation | null {
  if (!isInsideBoard(position.row, position.col)) {
    return "outside-board";
  }

  if (board[position.row][position.col]) {
    return "occupied";
  }

  const lastRank = player === "sente" ? 0 : 8;
  const secondLastRank = player === "sente" ? 1 : 7;

  if ((type === "pawn" || type === "lance") && position.row === lastRank) {
    return "dead-rank";
  }

  if (
    type === "knight" &&
    (position.row === lastRank || position.row === secondLastRank)
  ) {
    return "dead-rank";
  }

  if (type === "pawn" && hasUnpromotedPawnInFile(board, player, position.col)) {
    return "nifu";
  }

  return null;
}

export function canDropPiece(
  board: Board,
  type: HandPieceType,
  player: Player,
  position: Position,
): boolean {
  return getDropViolation(board, type, player, position) === null;
}

export function getLegalDrops(
  board: Board,
  type: HandPieceType,
  player: Player,
): Position[] {
  const positions: Position[] = [];

  for (let row = 0; row < 9; row += 1) {
    for (let col = 0; col < 9; col += 1) {
      const position = { row, col };
      if (canDropPiece(board, type, player, position)) {
        positions.push(position);
      }
    }
  }

  return positions;
}

export function dropPiece(
  board: Board,
  type: HandPieceType,
  player: Player,
  position: Position,
): Board {
  if (!canDropPiece(board, type, player, position)) {
    return board;
  }

  const nextBoard = board.map((row) => [...row]);
  nextBoard[position.row][position.col] = { type, player };
  return nextBoard;
}

export function getLegalMoves(board: Board, position: Position): Position[] {
  const piece = board[position.row]?.[position.col];

  if (!piece) {
    return [];
  }

  const moves: Position[] = [];

  for (const [rowOffset, colOffset] of getStepDirections(piece)) {
    const row = position.row + rowOffset;
    const col = position.col + colOffset;

    if (!isInsideBoard(row, col)) {
      continue;
    }

    const destination = board[row][col];
    if (!destination || destination.player !== piece.player) {
      moves.push({ row, col });
    }
  }

  for (const [rowOffset, colOffset] of getSlidingDirections(piece)) {
    let row = position.row + rowOffset;
    let col = position.col + colOffset;

    while (isInsideBoard(row, col)) {
      const destination = board[row][col];

      if (!destination) {
        moves.push({ row, col });
      } else {
        if (destination.player !== piece.player) {
          moves.push({ row, col });
        }
        break;
      }

      row += rowOffset;
      col += colOffset;
    }
  }

  return moves;
}

export function findKing(board: Board, player: Player): Position | null {
  for (let row = 0; row < 9; row += 1) {
    for (let col = 0; col < 9; col += 1) {
      const piece = board[row][col];
      if (piece?.player === player && piece.type === "king") {
        return { row, col };
      }
    }
  }

  return null;
}

export function getAttackersOfSquare(
  board: Board,
  position: Position,
  attacker: Player,
): Position[] {
  const attackers: Position[] = [];

  for (let row = 0; row < 9; row += 1) {
    for (let col = 0; col < 9; col += 1) {
      const piece = board[row][col];
      if (!piece || piece.player !== attacker) {
        continue;
      }

      const from = { row, col };
      if (
        getLegalMoves(board, from).some(
          (move) => move.row === position.row && move.col === position.col,
        )
      ) {
        attackers.push(from);
      }
    }
  }

  return attackers;
}

export function isSquareAttackedBy(
  board: Board,
  position: Position,
  attacker: Player,
): boolean {
  return getAttackersOfSquare(board, position, attacker).length > 0;
}

export function isKingInDanger(board: Board, player: Player): boolean {
  const king = findKing(board, player);
  if (!king) {
    return true;
  }

  const attacker = player === "sente" ? "gote" : "sente";
  return isSquareAttackedBy(board, king, attacker);
}

export function movePiece(
  board: Board,
  from: Position,
  to: Position,
): Board {
  const movingPiece = board[from.row]?.[from.col];
  const isLegalDestination = getLegalMoves(board, from).some(
    (position) => position.row === to.row && position.col === to.col,
  );

  if (!movingPiece || !isLegalDestination) {
    return board;
  }

  const nextBoard = board.map((row) => [...row]);
  nextBoard[from.row][from.col] = null;
  nextBoard[to.row][to.col] = movingPiece;

  return nextBoard;
}
