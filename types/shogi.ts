export type Player = "sente" | "gote";

export type PieceType =
  | "king"
  | "rook"
  | "bishop"
  | "gold"
  | "silver"
  | "knight"
  | "lance"
  | "pawn";

export type Piece = {
  type: PieceType;
  player: Player;
  promoted?: boolean;
};

export type Square = Piece | null;
export type Board = Square[][];

export type Position = {
  row: number;
  col: number;
};

export type ManaByPlayer = Record<Player, number>;

export type HandPieceType = Exclude<PieceType, "king">;
export type HandCounts = Record<HandPieceType, number>;
export type HandsByPlayer = Record<Player, HandCounts>;

export type ActionBlockReason =
  | "mana"
  | "cooldown"
  | "invalid"
  | "gameOver";

export type GameState = {
  board: Board;
  cooldownUntil: Record<Player, number>;
  mana: ManaByPlayer;
  hands: HandsByPlayer;
  winner: Player | null;
};

export type GameAction =
  | {
      kind: "move";
      from: Position;
      promote: boolean;
      to: Position;
    }
  | {
      kind: "drop";
      player: Player;
      position: Position;
      type: HandPieceType;
    };

export type GameActionResult = {
  action: GameAction;
  blockReason: ActionBlockReason | null;
  canPromote: boolean;
  didPromote: boolean;
  movingPiece: Piece | null;
  state: GameState;
  success: boolean;
};
