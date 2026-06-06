"use client";

import { useEffect, useMemo, useRef, useState } from "react";

import { initialBoard } from "@/lib/initialBoard";
import { chooseCpuAction, CPU_THINK_INTERVAL_MS } from "@/lib/cpu";
import type { CpuStalemateState } from "@/lib/cpu";
import { resolveGameAction } from "@/lib/game";
import {
  ACTION_COOLDOWN_MS,
  getActionBlockReason,
  getLegalMoves,
  getLegalDrops,
  getDropViolation,
  getHandPieceManaCost,
  findKing,
  getPieceCooldownUntil,
  getPieceManaCost,
  isKingInDanger,
  MAX_MANA,
  MANA_REGEN_INTERVAL_MS,
  promotePiece,
} from "@/lib/shogi";
import type {
  ActionBlockReason,
  GameAction,
  GameActionResult,
  GameState,
  HandCounts,
  HandPieceType,
  Piece,
  PieceType,
  Player,
  Position,
} from "@/types/shogi";

const pieceLabels: Record<PieceType, string> = {
  king: "王",
  rook: "飛",
  bishop: "角",
  gold: "金",
  silver: "銀",
  knight: "桂",
  lance: "香",
  pawn: "歩",
};

const promotedPieceLabels: Partial<Record<PieceType, string>> = {
  pawn: "と",
  lance: "成香",
  knight: "成桂",
  silver: "成銀",
  bishop: "馬",
  rook: "龍",
};

function getPieceLabel(piece: Piece): string {
  return piece.promoted
    ? promotedPieceLabels[piece.type] ?? pieceLabels[piece.type]
    : pieceLabels[piece.type];
}

const positionKey = ({ row, col }: Position) => `${row}-${col}`;
const getCurrentTime = () => Date.now();

type PendingPromotion = {
  position: Position;
  piece: Piece;
};

type GamePhase = "ready" | "playing" | "gameOver";

type BoardEffectType =
  | "captureByPlayer"
  | "captureByCpu"
  | "promote"
  | "checkByPlayer"
  | "checkByCpu";

type BoardEffect = {
  id: number;
  position: Position;
  type: BoardEffectType;
};

type ManaSpendEffect = {
  amount: number;
  id: number;
  owner: Player;
  position: Position;
};

type SelectedHandPiece = {
  player: Player;
  type: HandPieceType;
};

type BlockFeedback = {
  key: number;
  player: Player;
  positionKey?: string;
  reason: ActionBlockReason;
};

const handPieceTypes: HandPieceType[] = [
  "rook",
  "bishop",
  "gold",
  "silver",
  "knight",
  "lance",
  "pawn",
];

function createEmptyHand(): HandCounts {
  return {
    rook: 0,
    bishop: 0,
    gold: 0,
    silver: 0,
    knight: 0,
    lance: 0,
    pawn: 0,
  };
}

function createInitialGameState(): GameState {
  return {
    board: initialBoard.map((row) => [...row]),
    cooldownUntil: { sente: 0, gote: 0 },
    mana: { sente: 0, gote: 0 },
    hands: { sente: createEmptyHand(), gote: createEmptyHand() },
    winner: null,
  };
}

type ManaGaugeProps = {
  cooldownRemaining: number;
  feedbackReason: ActionBlockReason | null;
  label: string;
  mana: number;
  player: Player;
  visualMana: number;
};

function ManaGauge({
  cooldownRemaining,
  feedbackReason,
  label,
  mana,
  player,
  visualMana,
}: ManaGaugeProps) {
  const fillColor = player === "sente" ? "bg-blue-600" : "bg-red-600";
  const isCoolingDown = cooldownRemaining > 0;
  const cooldownProgress = Math.max(
    0,
    Math.min(100, (cooldownRemaining / ACTION_COOLDOWN_MS) * 100),
  );

  return (
    <div
      className={`flex h-full min-h-0 flex-col items-center rounded-lg border px-1.5 py-2 shadow-sm transition sm:px-2 ${
        isCoolingDown
          ? "border-slate-500 bg-slate-200/80"
          : "border-stone-400/70 bg-white/65"
      } ${feedbackReason === "mana" ? "mana-warning" : feedbackReason === "cooldown" ? "cooldown-warning" : ""}`}
    >
      <div className="text-center text-[9px] font-black leading-tight text-stone-800 sm:text-xs">
        {label}
      </div>
      <div className="mt-1 text-center text-[9px] font-bold text-stone-600 sm:text-[11px]">
        {mana} / {MAX_MANA}
      </div>
      <div
        className="my-2 grid min-h-0 w-5 flex-1 grid-rows-10 gap-0.5 sm:w-8 sm:gap-1"
        aria-label={`${label}のマナ ${mana} / ${MAX_MANA}`}
      >
        {Array.from({ length: MAX_MANA }, (_, displayIndex) => {
          const manaLevel = MAX_MANA - displayIndex;
          const fillRatio = Math.max(
            0,
            Math.min(1, visualMana - (manaLevel - 1)),
          );

          return (
            <div
              key={manaLevel}
              className="relative min-h-0 overflow-hidden rounded-[2px] border border-stone-600/60 bg-stone-200"
            >
              <div
                className={`absolute inset-x-0 bottom-0 transition-[height] duration-100 ease-linear ${fillColor}`}
                style={{ height: `${fillRatio * 100}%` }}
              />
              <div className="pointer-events-none absolute inset-0 bg-gradient-to-r from-white/30 via-transparent to-black/10" />
            </div>
          );
        })}
      </div>
      <div className="w-full text-center text-[8px] font-bold leading-tight sm:text-[10px]">
        <span className={isCoolingDown ? "text-slate-600" : "text-emerald-700"}>
          {isCoolingDown ? "COOL" : "READY"}
        </span>
      </div>
      <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-stone-300">
        <div
          className={`h-full transition-[width] duration-75 ${isCoolingDown ? "bg-slate-600" : "bg-emerald-500"}`}
          style={{ width: `${isCoolingDown ? cooldownProgress : 100}%` }}
        />
      </div>
    </div>
  );
}

type HandAreaProps = {
  cooldownRemaining: number;
  counts: HandCounts;
  feedbackKey: number | null;
  feedbackReason: ActionBlockReason | null;
  label: string;
  mana: number;
  player: Player;
  readOnly?: boolean;
  selectedHandPiece: SelectedHandPiece | null;
  onSelect: (player: Player, type: HandPieceType) => void;
};

function HandArea({
  cooldownRemaining,
  counts,
  feedbackKey,
  feedbackReason,
  label,
  mana,
  player,
  readOnly = false,
  selectedHandPiece,
  onSelect,
}: HandAreaProps) {
  const pieces = handPieceTypes.filter((type) => counts[type] > 0);
  const isCoolingDown = cooldownRemaining > 0;

  return (
    <section className={`rounded-lg border border-stone-500/60 p-2.5 transition ${isCoolingDown ? "bg-slate-200/70" : "bg-white/55"}`}>
      <h2 className="mb-2 text-xs font-bold tracking-wider text-stone-700 sm:text-sm">
        {label}
      </h2>
      <div className="flex min-h-10 flex-wrap gap-2">
        {pieces.length === 0 ? (
          <span className="self-center text-xs text-stone-500">なし</span>
        ) : (
          pieces.map((type) => {
            const isSelected =
              selectedHandPiece?.player === player &&
              selectedHandPiece.type === type;
            const cost = getHandPieceManaCost(type);
            const lacksMana = mana < cost;
            const isBlocked = lacksMana || isCoolingDown;

            return (
              <button
                key={type}
                type="button"
                className={`relative overflow-hidden rounded-md border px-3 py-2 text-sm font-bold transition sm:text-base ${
                  isSelected
                    ? "border-blue-800 bg-blue-200 ring-2 ring-blue-600"
                    : isBlocked
                      ? "border-stone-300 bg-stone-100 text-stone-400"
                      : "border-amber-800/60 bg-[#f1cb82] text-stone-900 hover:bg-amber-200"
                }`}
                aria-pressed={isSelected}
                disabled={readOnly}
                onClick={() => onSelect(player, type)}
              >
                {pieceLabels[type]} × {counts[type]}
                {isBlocked && (
                  <span className="ml-1 text-xs" aria-hidden="true">🔒</span>
                )}
                {feedbackReason && isSelected && (
                  <span
                    key={feedbackKey}
                    className="lock-feedback absolute inset-0 bg-stone-950/20"
                  />
                )}
              </button>
            );
          })
        )}
      </div>
    </section>
  );
}

export function ShogiBoard() {
  const [gamePhase, setGamePhase] = useState<GamePhase>("ready");
  const [gameState, setGameState] =
    useState<GameState>(createInitialGameState);
  const gameStateRef = useRef(gameState);
  const [selectedPosition, setSelectedPosition] = useState<Position | null>(null);
  const [selectedHandPiece, setSelectedHandPiece] =
    useState<SelectedHandPiece | null>(null);
  const [pendingPromotion, setPendingPromotion] =
    useState<PendingPromotion | null>(null);
  const [boardEffects, setBoardEffects] = useState<BoardEffect[]>([]);
  const [manaSpendEffects, setManaSpendEffects] =
    useState<ManaSpendEffect[]>([]);
  const [dropError, setDropError] = useState<string | null>(null);
  const [now, setNow] = useState(getCurrentTime);
  const [manaCycleStartedAt, setManaCycleStartedAt] = useState<
    Record<Player, number>
  >(() => {
    const initialTime = getCurrentTime();
    return { sente: initialTime, gote: initialTime };
  });
  const [blockFeedback, setBlockFeedback] =
    useState<BlockFeedback | null>(null);
  const [cpuMessage, setCpuMessage] = useState("CPU: 思考待機中");
  const actionLockRef = useRef<Record<Player, boolean>>({
    sente: false,
    gote: false,
  });
  const manaCycleStartedAtRef = useRef(manaCycleStartedAt);
  const feedbackKeyRef = useRef(0);
  const effectKeyRef = useRef(0);
  const manaSpendEffectKeyRef = useRef(0);
  const manaSpendTimeoutsRef = useRef<number[]>([]);
  const cpuMoveHistoryRef = useRef<GameAction[]>([]);
  const cpuStalemateRef = useRef<CpuStalemateState>({
    lastCpuActionAt: getCurrentTime(),
    lastPlayerActionAt: getCurrentTime(),
    passiveThinkCount: 0,
  });

  function triggerBoardEffect(type: BoardEffectType, position: Position) {
    effectKeyRef.current += 1;
    const effect = { id: effectKeyRef.current, position, type };
    setBoardEffects((current) => [...current, effect]);
    window.setTimeout(() => {
      setBoardEffects((current) =>
        current.filter((item) => item.id !== effect.id),
      );
    }, type === "promote" ? 1100 : 850);
  }

  function triggerManaSpendEffect(
    owner: Player,
    position: Position,
    amount: number,
  ) {
    if (amount <= 0) return;
    manaSpendEffectKeyRef.current += 1;
    const effect = {
      amount,
      id: manaSpendEffectKeyRef.current,
      owner,
      position,
    };
    setManaSpendEffects((current) => [...current, effect]);
    const timeoutId = window.setTimeout(() => {
      setManaSpendEffects((current) =>
        current.filter((item) => item.id !== effect.id),
      );
      manaSpendTimeoutsRef.current = manaSpendTimeoutsRef.current.filter(
        (id) => id !== timeoutId,
      );
    }, 1000);
    manaSpendTimeoutsRef.current.push(timeoutId);
  }

  useEffect(() => () => {
    for (const timeoutId of manaSpendTimeoutsRef.current) {
      window.clearTimeout(timeoutId);
    }
    manaSpendTimeoutsRef.current = [];
  }, []);

  function commitGameAction(action: GameAction): GameActionResult {
    const stateBefore = gameStateRef.current;
    const capturedPiece = action.kind === "move"
      ? stateBefore.board[action.to.row]?.[action.to.col] ?? null
      : null;
    const result = resolveGameAction(
      stateBefore,
      action,
      getCurrentTime(),
    );

    if (result.success) {
      if (result.movingPiece) {
        const actionTime = getCurrentTime();
        const player = result.movingPiece.player;
        cpuStalemateRef.current = {
          ...cpuStalemateRef.current,
          [player === "sente" ? "lastPlayerActionAt" : "lastCpuActionAt"]:
            actionTime,
          passiveThinkCount: 0,
        };
        manaCycleStartedAtRef.current = {
          ...manaCycleStartedAtRef.current,
          [player]: actionTime,
        };
        setManaCycleStartedAt((current) => ({
          ...current,
          [player]: actionTime,
        }));
      }
      gameStateRef.current = result.state;
      setGameState(result.state);
      setNow(getCurrentTime());

      const destination = action.kind === "move" ? action.to : action.position;
      if (result.movingPiece) {
        const player = result.movingPiece.player;
        triggerManaSpendEffect(
          player,
          destination,
          stateBefore.mana[player] - result.state.mana[player],
        );
      }
      if (capturedPiece && capturedPiece.type !== "king" && result.movingPiece) {
        triggerBoardEffect(
          result.movingPiece.player === "sente"
            ? "captureByPlayer"
            : "captureByCpu",
          destination,
        );
      }
      if (result.didPromote) {
        triggerBoardEffect("promote", destination);
      }

      if (result.movingPiece) {
        const checkedPlayer = result.movingPiece.player === "sente"
          ? "gote"
          : "sente";
        const wasChecked = isKingInDanger(stateBefore.board, checkedPlayer);
        const isChecked = isKingInDanger(result.state.board, checkedPlayer);
        const checkedKing = findKing(result.state.board, checkedPlayer);
        if (!wasChecked && isChecked && checkedKing) {
          triggerBoardEffect(
            result.movingPiece.player === "sente"
              ? "checkByPlayer"
              : "checkByCpu",
            checkedKing,
          );
        }
      }

      if (result.state.winner) setGamePhase("gameOver");
    }

    return result;
  }

  function showBlockedAction(
    player: Player,
    reason: ActionBlockReason,
    position?: Position,
  ) {
    feedbackKeyRef.current += 1;
    setBlockFeedback({
      key: feedbackKeyRef.current,
      player,
      positionKey: position ? positionKey(position) : undefined,
      reason,
    });
    setDropError(
      reason === "mana"
        ? "マナが足りません"
        : reason === "cooldown"
          ? "クールダウン中です"
          : reason === "gameOver"
            ? "ゲームは終了しています"
            : "その操作はできません",
    );
  }

  useEffect(() => {
    if (gamePhase !== "playing" || gameState.winner) {
      return;
    }

    const intervalId = window.setInterval(() => {
      const tickTime = getCurrentTime();
      setNow(tickTime);
      const current = gameStateRef.current;
      if (current.winner) {
        return;
      }

      const nextMana = { ...current.mana };
      const nextCycleStartedAt = { ...manaCycleStartedAtRef.current };
      let changed = false;

      for (const player of ["sente", "gote"] as const) {
        if (current.mana[player] >= MAX_MANA) {
          continue;
        }

        const elapsed = tickTime - manaCycleStartedAtRef.current[player];
        if (elapsed < MANA_REGEN_INTERVAL_MS) {
          continue;
        }

        const gainedMana = Math.floor(elapsed / MANA_REGEN_INTERVAL_MS);
        nextMana[player] = Math.min(
          MAX_MANA,
          current.mana[player] + gainedMana,
        );
        nextCycleStartedAt[player] +=
          gainedMana * MANA_REGEN_INTERVAL_MS;
        changed = true;
      }

      if (!changed) {
        return;
      }

      const nextState = { ...current, mana: nextMana };
      manaCycleStartedAtRef.current = nextCycleStartedAt;
      setManaCycleStartedAt(nextCycleStartedAt);
      gameStateRef.current = nextState;
      setGameState(nextState);
    }, 100);

    return () => window.clearInterval(intervalId);
  }, [gamePhase, gameState.winner]);

  useEffect(() => {
    if (gamePhase !== "playing" || gameState.winner || pendingPromotion) {
      return;
    }

    const intervalId = window.setInterval(() => {
      if (actionLockRef.current.gote) {
        return;
      }

      const decision = chooseCpuAction(
        gameStateRef.current,
        getCurrentTime(),
        cpuMoveHistoryRef.current,
        cpuStalemateRef.current,
      );
      if (!decision) {
        cpuStalemateRef.current = {
          ...cpuStalemateRef.current,
          passiveThinkCount: cpuStalemateRef.current.passiveThinkCount + 1,
        };
        return;
      }

      actionLockRef.current.gote = true;
      const result = commitGameAction(decision.action);
      window.setTimeout(() => {
        actionLockRef.current.gote = false;
      }, 180);

      if (result.success) {
        console.debug("CPU move:", {
          action: decision.action,
          reason: decision.reason,
          score: Math.round(decision.score),
        });
        cpuMoveHistoryRef.current = [
          ...cpuMoveHistoryRef.current,
          decision.action,
        ].slice(-4);
        setCpuMessage(
          decision.reason === "kingEscape"
            ? "CPU: 王を安全なマスへ逃がしました"
            : decision.reason === "captureAttacker"
              ? "CPU: 王を狙う駒を取りました"
              : decision.reason === "blockAttack"
                ? "CPU: 王への攻撃を防ぎました"
                : decision.reason === "win"
                  ? "CPU: 王を取りました"
                  : decision.reason === "check"
                    ? "CPU: 王手をかけました"
                    : decision.reason === "stripKingDefender"
                      ? "CPU: 王周辺の守備駒をはがしました"
                      : decision.reason === "createAttackOutpost"
                        ? "CPU: 守られた攻撃拠点を作りました"
                    : decision.reason === "attackKingArea"
                      ? "CPU: 王の逃げ道を狭めました"
                      : decision.reason === "openAttackLine"
                        ? "CPU: 王への攻撃ラインを開きました"
                        : decision.reason === "advanceAttacker"
                          ? "CPU: 攻撃駒を王へ近づけました"
                    : decision.reason === "advance"
                      ? "CPU: 駒を前進させました"
                  : "CPU: 行動しました",
        );
      }
    }, CPU_THINK_INTERVAL_MS);

    return () => window.clearInterval(intervalId);
  // commitGameAction reads the latest state from refs; recreating this interval
  // after every render would make CPU scheduling unstable.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gamePhase, gameState.winner, pendingPromotion]);

  useEffect(() => {
    if (!dropError) {
      return;
    }

    const timeoutId = window.setTimeout(() => setDropError(null), 2000);
    return () => window.clearTimeout(timeoutId);
  }, [dropError]);

  useEffect(() => {
    if (!blockFeedback) {
      return;
    }

    const timeoutId = window.setTimeout(() => setBlockFeedback(null), 550);
    return () => window.clearTimeout(timeoutId);
  }, [blockFeedback]);

  const cooldownRemaining: Record<Player, number> = {
    sente: Math.max(0, gameState.cooldownUntil.sente - now),
    gote: Math.max(0, gameState.cooldownUntil.gote - now),
  };
  const visualMana: Record<Player, number> = {
    sente: gamePhase !== "playing" ? gameState.mana.sente : Math.min(
      MAX_MANA,
      gameState.mana.sente +
        (now - manaCycleStartedAt.sente) /
          MANA_REGEN_INTERVAL_MS,
    ),
    gote: gamePhase !== "playing" ? gameState.mana.gote : Math.min(
      MAX_MANA,
      gameState.mana.gote +
        (now - manaCycleStartedAt.gote) /
          MANA_REGEN_INTERVAL_MS,
    ),
  };

  const selectedPiece = selectedPosition
    ? gameState.board[selectedPosition.row]?.[selectedPosition.col]
    : null;
  const selectedPieceCost = selectedPiece
    ? getPieceManaCost(selectedPiece)
    : null;
  const hasEnoughMana = Boolean(
    selectedPiece &&
      selectedPieceCost !== null &&
      gameState.mana[selectedPiece.player] >= selectedPieceCost,
  );
  const selectedPieceBlockReason = selectedPiece && selectedPieceCost !== null
    ? getActionBlockReason({
        cooldownUntil: getPieceCooldownUntil(
          selectedPiece,
          gameState.cooldownUntil[selectedPiece.player],
        ),
        cost: selectedPieceCost,
        isGameOver: Boolean(gameState.winner),
        isValid: true,
        mana: gameState.mana[selectedPiece.player],
        now,
      })
    : null;

  const legalMoveKeys = useMemo(() => {
    if (!selectedPosition || selectedPieceBlockReason) {
      return new Set<string>();
    }

    return new Set(
      getLegalMoves(gameState.board, selectedPosition).map(positionKey),
    );
  }, [gameState.board, selectedPieceBlockReason, selectedPosition]);

  const selectedHandCost = selectedHandPiece
    ? getHandPieceManaCost(selectedHandPiece.type)
    : null;
  const hasEnoughManaForDrop = Boolean(
    selectedHandPiece &&
      selectedHandCost !== null &&
      gameState.mana[selectedHandPiece.player] >= selectedHandCost,
  );
  const selectedHandBlockReason = selectedHandPiece && selectedHandCost !== null
    ? getActionBlockReason({
        cooldownUntil: gameState.cooldownUntil[selectedHandPiece.player],
        cost: selectedHandCost,
        isGameOver: Boolean(gameState.winner),
        isValid: true,
        mana: gameState.mana[selectedHandPiece.player],
        now,
      })
    : null;

  const legalDropKeys = useMemo(() => {
    if (!selectedHandPiece || selectedHandBlockReason) {
      return new Set<string>();
    }

    return new Set(
      getLegalDrops(
        gameState.board,
        selectedHandPiece.type,
        selectedHandPiece.player,
      ).map(positionKey),
    );
  }, [gameState.board, selectedHandBlockReason, selectedHandPiece]);

  function handleSquareClick(position: Position) {
    if (gamePhase !== "playing" || gameState.winner) {
      return;
    }

    if (pendingPromotion) {
      return;
    }

    const key = positionKey(position);

    if (selectedHandPiece) {
      const targetPiece = gameState.board[position.row][position.col];

      if (targetPiece) {
        if (targetPiece.player === "gote") {
          return;
        }

        setSelectedHandPiece(null);
        setSelectedPosition(position);

        const targetBlockReason = getActionBlockReason({
          cooldownUntil: getPieceCooldownUntil(
            targetPiece,
            gameState.cooldownUntil[targetPiece.player],
          ),
          cost: getPieceManaCost(targetPiece),
          isGameOver: Boolean(gameState.winner),
          isValid: true,
          mana: gameState.mana[targetPiece.player],
          now: getCurrentTime(),
        });

        if (targetBlockReason) {
          showBlockedAction(targetPiece.player, targetBlockReason, position);
        }
        return;
      }

      if (actionLockRef.current[selectedHandPiece.player]) {
        showBlockedAction(selectedHandPiece.player, "cooldown");
        return;
      }

      if (selectedHandBlockReason) {
        showBlockedAction(
          selectedHandPiece.player,
          selectedHandBlockReason,
        );
        return;
      }

      const violation = getDropViolation(
        gameState.board,
        selectedHandPiece.type,
        selectedHandPiece.player,
        position,
      );

      if (violation) {
        setDropError(
          violation === "nifu"
            ? "二歩です"
            : violation === "occupied"
              ? "駒のあるマスには打てません"
              : "この駒はそこに打てません",
        );
        return;
      }

      actionLockRef.current[selectedHandPiece.player] = true;
      window.setTimeout(() => {
        actionLockRef.current[selectedHandPiece.player] = false;
      }, 180);

      const result = commitGameAction({
        kind: "drop",
        player: selectedHandPiece.player,
        position,
        type: selectedHandPiece.type,
      });

      if (!result.success) {
        showBlockedAction(
          selectedHandPiece.player,
          result.blockReason ?? "invalid",
        );
        return;
      }

      setDropError(null);
      setSelectedHandPiece(null);
      return;
    }

    if (selectedPosition && legalMoveKeys.has(key)) {
      const movingPiece =
        gameState.board[selectedPosition.row]?.[selectedPosition.col];

      if (!movingPiece) {
        setSelectedPosition(null);
        return;
      }

      if (actionLockRef.current[movingPiece.player]) {
        showBlockedAction(movingPiece.player, "cooldown", selectedPosition);
        return;
      }

      actionLockRef.current[movingPiece.player] = true;
      window.setTimeout(() => {
        actionLockRef.current[movingPiece.player] = false;
      }, 180);

      const result = commitGameAction({
        kind: "move",
        from: selectedPosition,
        promote: false,
        to: position,
      });

      if (!result.success) {
        showBlockedAction(
          movingPiece.player,
          result.blockReason ?? "invalid",
          selectedPosition,
        );
        return;
      }

      if (result.state.winner) {
        setPendingPromotion(null);
      } else if (result.canPromote) {
        setPendingPromotion({ position, piece: movingPiece });
      }

      setSelectedPosition(null);
      return;
    }

    const square = gameState.board[position.row][position.col];

    if (!square) {
      if (selectedPosition && selectedPiece && selectedPieceBlockReason) {
        showBlockedAction(
          selectedPiece.player,
          selectedPieceBlockReason,
          selectedPosition,
        );
      }
      return;
    }

    if (square.player === "gote") {
      return;
    }

    setSelectedHandPiece(null);
    const pieceCost = getPieceManaCost(square);
    const blockReason = getActionBlockReason({
      cooldownUntil: getPieceCooldownUntil(
        square,
        gameState.cooldownUntil[square.player],
      ),
      cost: pieceCost,
      isGameOver: Boolean(gameState.winner),
      isValid: true,
      mana: gameState.mana[square.player],
      now: getCurrentTime(),
    });

    setSelectedPosition((current) => {
      const isSamePosition =
        current?.row === position.row && current.col === position.col;
      return isSamePosition ? null : position;
    });

    if (blockReason) {
      showBlockedAction(square.player, blockReason, position);
    }
  }

  function handleHandPieceSelect(player: Player, type: HandPieceType) {
    if (
      gamePhase !== "playing" ||
      player === "gote" ||
      gameState.winner ||
      pendingPromotion
    ) {
      return;
    }

    setSelectedPosition(null);
    setDropError(null);
    setCpuMessage("CPU: 思考待機中");
    setSelectedHandPiece((current) =>
      current?.player === player && current.type === type
        ? null
        : { player, type },
    );

    const blockReason = getActionBlockReason({
      cooldownUntil: gameState.cooldownUntil[player],
      cost: getHandPieceManaCost(type),
      isGameOver: Boolean(gameState.winner),
      isValid: gameState.hands[player][type] > 0,
      mana: gameState.mana[player],
      now: getCurrentTime(),
    });

    if (blockReason) {
      showBlockedAction(player, blockReason);
    }
  }

  function handlePromotionChoice(shouldPromote: boolean) {
    if (gameState.winner || !pendingPromotion) {
      return;
    }

    if (shouldPromote) {
      const stateBeforePromotion = gameStateRef.current;
      const promotedState = {
        ...stateBeforePromotion,
        board: promotePiece(
          stateBeforePromotion.board,
          pendingPromotion.position,
        ),
      };
      gameStateRef.current = promotedState;
      setGameState(promotedState);
      triggerBoardEffect("promote", pendingPromotion.position);

      const checkedPlayer = pendingPromotion.piece.player === "sente"
        ? "gote"
        : "sente";
      if (
        !isKingInDanger(stateBeforePromotion.board, checkedPlayer) &&
        isKingInDanger(promotedState.board, checkedPlayer)
      ) {
        const checkedKing = findKing(promotedState.board, checkedPlayer);
        if (checkedKing) {
          triggerBoardEffect(
            pendingPromotion.piece.player === "sente"
              ? "checkByPlayer"
              : "checkByCpu",
            checkedKing,
          );
        }
      }
    }

    setPendingPromotion(null);
  }

  function handleReset() {
    const initialState = createInitialGameState();
    gameStateRef.current = initialState;
    setGameState(initialState);
    setSelectedPosition(null);
    setSelectedHandPiece(null);
    setPendingPromotion(null);
    setGamePhase("ready");
    setBoardEffects([]);
    setManaSpendEffects([]);
    for (const timeoutId of manaSpendTimeoutsRef.current) {
      window.clearTimeout(timeoutId);
    }
    manaSpendTimeoutsRef.current = [];
    setDropError(null);
    actionLockRef.current = { sente: false, gote: false };
    cpuMoveHistoryRef.current = [];
    const resetTime = getCurrentTime();
    cpuStalemateRef.current = {
      lastCpuActionAt: resetTime,
      lastPlayerActionAt: resetTime,
      passiveThinkCount: 0,
    };
    manaCycleStartedAtRef.current = {
      sente: resetTime,
      gote: resetTime,
    };
    setManaCycleStartedAt({ sente: resetTime, gote: resetTime });
    setNow(resetTime);
    setCpuMessage("CPU: 待機中");
  }

  function handleStart() {
    const startTime = getCurrentTime();
    cpuStalemateRef.current = {
      lastCpuActionAt: startTime,
      lastPlayerActionAt: startTime,
      passiveThinkCount: 0,
    };
    manaCycleStartedAtRef.current = { sente: startTime, gote: startTime };
    setManaCycleStartedAt({ sente: startTime, gote: startTime });
    setNow(startTime);
    setCpuMessage("CPU: 思考待機中");
    setGamePhase("playing");
  }

  return (
    <div className="w-full max-w-[min(98vw,820px)]">
      <div className="mb-3 rounded-lg border border-indigo-300 bg-indigo-50 px-4 py-2 text-center text-sm font-bold text-indigo-950">
        対戦モード：先手 人間 / 後手 CPU
      </div>
      <p className="mb-3 text-left text-xs font-semibold text-indigo-800">
        {cpuMessage}
      </p>

      <div className="mb-3">
        <HandArea
          cooldownRemaining={cooldownRemaining.gote}
          counts={gameState.hands.gote}
          feedbackKey={blockFeedback?.player === "gote" ? blockFeedback.key : null}
          feedbackReason={blockFeedback?.player === "gote" ? blockFeedback.reason : null}
          label="後手の持ち駒"
          mana={gameState.mana.gote}
          player="gote"
          readOnly
          selectedHandPiece={selectedHandPiece}
          onSelect={handleHandPieceSelect}
        />
      </div>

      <div className="grid grid-cols-[2.5rem_minmax(0,1fr)_2.5rem] items-stretch gap-1.5 sm:grid-cols-[5rem_minmax(0,640px)_5rem] sm:gap-3">
        <ManaGauge
          cooldownRemaining={cooldownRemaining.gote}
          feedbackReason={blockFeedback?.player === "gote" ? blockFeedback.reason : null}
          label="後手 CPU"
          mana={gameState.mana.gote}
          player="gote"
          visualMana={visualMana.gote}
        />

        <div className="min-w-0">
          <div className="mb-2 flex items-center justify-between px-1 text-xs font-semibold tracking-[0.2em] text-stone-600 sm:text-sm">
            <span>△ 後手</span>
            <span>先手 ▲</span>
          </div>

          <div
            className={`grid aspect-square w-full grid-cols-9 grid-rows-9 gap-px overflow-hidden border-2 border-stone-900 bg-stone-800 shadow-[0_12px_35px_rgba(67,43,20,0.22)] ${
              boardEffects.some((effect) => effect.type === "captureByPlayer")
                ? "board-capture-player"
                : boardEffects.some((effect) => effect.type === "captureByCpu")
                  ? "board-capture-cpu"
                  : boardEffects.some((effect) => effect.type === "checkByPlayer")
                    ? "board-check-player"
                    : boardEffects.some((effect) => effect.type === "checkByCpu")
                      ? "board-check-cpu"
                      : ""
            }`}
            role="grid"
            aria-label="将棋の初期配置"
          >
        {gameState.board.flatMap((row, rowIndex) =>
          row.map((square, columnIndex) => {
            const position = { row: rowIndex, col: columnIndex };
            const key = positionKey(position);
            const isSelected =
              selectedPosition?.row === rowIndex &&
              selectedPosition.col === columnIndex;
            const isLegalMove = legalMoveKeys.has(key);
            const isCapture = isLegalMove && Boolean(square);
            const isLegalDrop = legalDropKeys.has(key);
            const isBlockedFeedback =
              blockFeedback?.positionKey === key && Boolean(square);
            const cellEffects = boardEffects.filter(
              (effect) => positionKey(effect.position) === key,
            );
            const cellManaSpendEffects = manaSpendEffects.filter(
              (effect) => positionKey(effect.position) === key,
            );
            const isPromoting = cellEffects.some(
              (effect) => effect.type === "promote",
            );

            return (
              <button
                key={key}
                type="button"
                className={`relative flex aspect-square min-h-0 min-w-0 items-center justify-center outline-none transition-colors focus-visible:z-10 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-700 ${
                  isSelected
                    ? "bg-amber-300 ring-4 ring-inset ring-amber-700"
                    : isCapture
                      ? "bg-red-300 ring-4 ring-inset ring-red-700"
                      : isLegalMove
                        ? "bg-emerald-200 ring-4 ring-inset ring-emerald-600"
                        : isLegalDrop
                          ? "bg-sky-200 ring-4 ring-inset ring-sky-600"
                        : "bg-[#e2b565]"
                }`}
                role="gridcell"
                aria-label={
                  square
                    ? `${square.player === "sente" ? "先手" : "後手"}の${getPieceLabel(square)}${isSelected ? "、選択中" : isCapture ? "、取れる候補" : ""}`
                    : isLegalMove
                      ? "移動候補"
                      : isLegalDrop
                        ? "持ち駒を打てるマス"
                      : "空きマス"
                }
                onClick={() => handleSquareClick(position)}
              >
                {isLegalMove && !square && (
                  <span className="absolute h-[24%] w-[24%] rounded-full bg-emerald-700/70" />
                )}

                {isLegalDrop && (
                  <span className="absolute h-[26%] w-[26%] rounded-full border-2 border-sky-800 bg-sky-500/60" />
                )}

                {square && (
                  <span
                    className={`relative z-10 flex h-[82%] w-[72%] items-center justify-center bg-gradient-to-b from-[#f8dfa2] to-[#dca34d] text-[clamp(1rem,4.8vw,2.45rem)] font-bold leading-none shadow-[0_1px_2px_rgba(55,35,12,0.5)] [clip-path:polygon(50%_0%,96%_23%,88%_100%,12%_100%,4%_23%)] ${
                      square.player === "gote"
                        ? "rotate-180 text-red-950"
                        : "text-stone-950"
                    } ${isPromoting ? "piece-promote-awaken" : ""}`}
                  >
                    {getPieceLabel(square)}
                  </span>
                )}

                {cellEffects.map((effect) => (
                  <span
                    key={effect.id}
                    className={`pointer-events-none absolute inset-0 z-20 ${
                      effect.type === "captureByPlayer"
                        ? "capture-impact-player"
                        : effect.type === "captureByCpu"
                          ? "capture-impact-cpu"
                          : effect.type === "promote"
                            ? "promote-aura"
                            : effect.type === "checkByPlayer"
                              ? "check-king-player"
                              : "check-king-cpu"
                    }`}
                    aria-hidden="true"
                  />
                ))}

                {cellManaSpendEffects.map((effect) => (
                  <span
                    key={effect.id}
                    className={`mana-spend-effect pointer-events-none absolute right-[2%] top-[1%] z-40 text-[clamp(0.9rem,3.5vw,1.7rem)] font-black leading-none ${
                      effect.owner === "sente"
                        ? "mana-spend-player"
                        : "mana-spend-cpu"
                    }`}
                    aria-hidden="true"
                  >
                    -{effect.amount}
                  </span>
                ))}

                {isBlockedFeedback && (
                  <span
                    key={blockFeedback.key}
                    className="lock-feedback pointer-events-none absolute inset-1 flex items-center justify-center rounded bg-stone-950/45 text-[clamp(0.75rem,3vw,1.5rem)] text-white"
                    aria-hidden="true"
                  >
                    🔒
                  </span>
                )}
              </button>
            );
          }),
        )}
          </div>
        </div>

        <ManaGauge
          cooldownRemaining={cooldownRemaining.sente}
          feedbackReason={blockFeedback?.player === "sente" ? blockFeedback.reason : null}
          label="先手 YOU"
          mana={gameState.mana.sente}
          player="sente"
          visualMana={visualMana.sente}
        />
      </div>

      <div className="mt-3">
        <HandArea
          cooldownRemaining={cooldownRemaining.sente}
          counts={gameState.hands.sente}
          feedbackKey={blockFeedback?.player === "sente" ? blockFeedback.key : null}
          feedbackReason={blockFeedback?.player === "sente" ? blockFeedback.reason : null}
          label="先手の持ち駒"
          mana={gameState.mana.sente}
          player="sente"
          selectedHandPiece={selectedHandPiece}
          onSelect={handleHandPieceSelect}
        />
      </div>

      <p className="mt-3 text-center text-xs text-stone-600 sm:text-sm">
        {dropError
          ? dropError
          : selectedHandPiece && selectedHandBlockReason === "cooldown"
            ? "クールダウン中のため、この持ち駒は打てません。"
          : selectedHandPiece && !hasEnoughManaForDrop && selectedHandCost !== null
          ? `マナ不足：${pieceLabels[selectedHandPiece.type]}を打つには${selectedHandCost}マナ必要です。`
          : selectedHandPiece && selectedHandCost !== null
            ? `${pieceLabels[selectedHandPiece.type]}を打つ場所を選んでください。消費マナ：${selectedHandCost}`
          : selectedPiece && selectedPieceBlockReason === "cooldown"
            ? "クールダウン中のため、この駒は動かせません。"
          : selectedPiece && !hasEnoughMana && selectedPieceCost !== null
          ? `マナ不足：${getPieceLabel(selectedPiece)}を動かすには${selectedPieceCost}マナ必要です。`
          : selectedPiece && selectedPieceCost !== null
            ? `${getPieceLabel(selectedPiece)}の消費マナ：${selectedPieceCost}`
            : "駒を選び、ハイライトされたマスを押すと移動できます。"}
      </p>

      {pendingPromotion && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-stone-950/45 p-4">
          <div
            className="w-full max-w-sm rounded-xl border-2 border-amber-800 bg-[#f8edda] p-6 text-center shadow-2xl"
            role="dialog"
            aria-modal="true"
            aria-labelledby="promotion-title"
          >
            <p className="text-sm font-semibold text-amber-800">
              {getPieceLabel(pendingPromotion.piece)}が敵陣に入りました
            </p>
            <h2 id="promotion-title" className="mt-2 text-2xl font-bold text-stone-900">
              成りますか？
            </h2>
            <div className="mt-6 grid grid-cols-2 gap-3">
              <button
                type="button"
                className="rounded-lg bg-amber-700 px-4 py-3 font-bold text-white transition hover:bg-amber-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-800"
                onClick={() => handlePromotionChoice(true)}
              >
                成る
              </button>
              <button
                type="button"
                className="rounded-lg border border-stone-400 bg-white px-4 py-3 font-bold text-stone-800 transition hover:bg-stone-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stone-700"
                onClick={() => handlePromotionChoice(false)}
              >
                成らない
              </button>
            </div>
          </div>
        </div>
      )}

      {gamePhase === "ready" && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/60 p-4 backdrop-blur-[2px]">
          <div className="w-full max-w-md rounded-2xl border-2 border-amber-400 bg-[#f8edda] p-7 text-center shadow-2xl sm:p-9">
            <p className="text-xs font-bold tracking-[0.35em] text-amber-800">
              REALTIME MANA SHOGI
            </p>
            <h1 className="mt-3 text-3xl font-black text-stone-900 sm:text-4xl">
            マナ将棋
            </h1>
            <p className="mt-4 text-sm font-semibold text-stone-700 sm:text-base">
              マナを使って好きなタイミングで駒を動かせ
            </p>
            <button
              type="button"
              className="mt-7 w-full rounded-xl bg-gradient-to-b from-amber-500 to-amber-700 px-6 py-4 text-xl font-black text-white shadow-lg transition hover:brightness-110 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-amber-400"
              onClick={handleStart}
            >
              対局開始
            </button>
          </div>
        </div>
      )}

      {gameState.winner && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-stone-950/75 p-4">
          <div
            className="w-full max-w-md rounded-2xl border-4 border-amber-400 bg-[#f8edda] p-8 text-center shadow-2xl sm:p-10"
            role="dialog"
            aria-modal="true"
            aria-labelledby="victory-title"
          >
            <p className="text-sm font-bold tracking-[0.3em] text-amber-800">
              GAME OVER
            </p>
            <h2
              id="victory-title"
              className="mt-3 text-5xl font-black text-red-700 sm:text-6xl"
            >
              {gameState.winner === "sente" ? "先手" : "後手"} 勝利
            </h2>
            <p className="mt-4 text-sm text-stone-700">
              相手の王を取りました。
            </p>
            <button
              type="button"
              className="mt-7 rounded-lg bg-amber-700 px-7 py-3 text-lg font-bold text-white transition hover:bg-amber-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400"
              onClick={handleReset}
            >
              もう一度遊ぶ
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
