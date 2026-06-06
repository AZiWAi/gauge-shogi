import type { Board, PieceType, Player, Square } from "@/types/shogi";

const piece = (type: PieceType, player: Player): Square => ({ type, player });
const emptyRow = (): Square[] => Array.from({ length: 9 }, () => null);

export const initialBoard: Board = [
  [
    piece("lance", "gote"), piece("knight", "gote"),
    piece("silver", "gote"), piece("gold", "gote"),
    piece("king", "gote"), piece("gold", "gote"),
    piece("silver", "gote"), piece("knight", "gote"),
    piece("lance", "gote"),
  ],
  [null, piece("rook", "gote"), null, null, null, null, null, piece("bishop", "gote"), null],
  Array.from({ length: 9 }, () => piece("pawn", "gote")),
  emptyRow(),
  emptyRow(),
  emptyRow(),
  Array.from({ length: 9 }, () => piece("pawn", "sente")),
  [null, piece("bishop", "sente"), null, null, null, null, null, piece("rook", "sente"), null],
  [
    piece("lance", "sente"), piece("knight", "sente"),
    piece("silver", "sente"), piece("gold", "sente"),
    piece("king", "sente"), piece("gold", "sente"),
    piece("silver", "sente"), piece("knight", "sente"),
    piece("lance", "sente"),
  ],
];
