import { useEffect, useRef, useState } from 'react';

type GameTab = 'memory' | 'reflex';

interface MemoryCard {
  uid: number;
  pairId: string;
  symbol: string;
  label: string;
  matched: boolean;
}

const MEMORY_SYMBOLS = [
  { pairId: 'heart', symbol: '❤️', label: 'Corazón sano' },
  { pairId: 'apple', symbol: '🍎', label: 'Nutrición' },
  { pairId: 'water', symbol: '💧', label: 'Hidratación' },
  { pairId: 'sun', symbol: '☀️', label: 'Vitamina D' },
  { pairId: 'walk', symbol: '🚶', label: 'Caminata diaria' },
  { pairId: 'sleep', symbol: '😴', label: 'Buen descanso' },
  { pairId: 'leaf', symbol: '🌿', label: 'Calma mental' },
  { pairId: 'shield', symbol: '🛡️', label: 'Prevención' },
] as const;

const WELLNESS_TIPS = [
  'Tomar agua durante el día ayuda a mantener tu concentración y energía.',
  'Caminar 30 minutos al día fortalece tu corazón y mejora tu estado de ánimo.',
  'Llegar 15 minutos antes a tu consulta te permite pasar a admisión sin apuros.',
  'Dormir entre 7 y 8 horas diarias refuerza tu sistema inmunológico.',
] as const;

function buildShuffledDeck(): MemoryCard[] {
  const deck: MemoryCard[] = [];
  let uid = 1;
  for (const item of MEMORY_SYMBOLS) {
    deck.push({ uid: uid++, ...item, matched: false });
    deck.push({ uid: uid++, ...item, matched: false });
  }
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const current = deck[i];
    const swapWith = deck[j];
    if (current && swapWith) {
      deck[i] = swapWith;
      deck[j] = current;
    }
  }
  return deck;
}

function MemoryGame() {
  const [cards, setCards] = useState<MemoryCard[]>(() => buildShuffledDeck());
  const [flipped, setFlipped] = useState<number[]>([]);
  const [moves, setMoves] = useState(0);
  const [seconds, setSeconds] = useState(0);
  const [started, setStarted] = useState(false);
  const [bestMoves, setBestMoves] = useState<number | null>(null);
  const lockRef = useRef(false);

  const matchedCount = cards.filter((c) => c.matched).length / 2;
  const won = matchedCount === MEMORY_SYMBOLS.length;

  useEffect(() => {
    if (!started || won) return;
    const id = window.setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => window.clearInterval(id);
  }, [started, won]);

  useEffect(() => {
    if (won) {
      setBestMoves((prev) => (prev === null || moves < prev ? moves : prev));
    }
  }, [won, moves]);

  function resetGame() {
    lockRef.current = false;
    setCards(buildShuffledDeck());
    setFlipped([]);
    setMoves(0);
    setSeconds(0);
    setStarted(false);
  }

  function handleFlip(uid: number) {
    if (lockRef.current || won) return;
    const target = cards.find((c) => c.uid === uid);
    if (!target || target.matched || flipped.includes(uid)) return;

    if (!started) setStarted(true);
    const nextFlipped = [...flipped, uid];
    setFlipped(nextFlipped);

    if (nextFlipped.length === 2) {
      setMoves((m) => m + 1);
      const [firstUid, secondUid] = nextFlipped;
      const first = cards.find((c) => c.uid === firstUid);
      const second = cards.find((c) => c.uid === secondUid);
      if (first && second && first.pairId === second.pairId) {
        setCards((prev) =>
          prev.map((c) =>
            c.uid === firstUid || c.uid === secondUid ? { ...c, matched: true } : c,
          ),
        );
        setFlipped([]);
      } else {
        lockRef.current = true;
        window.setTimeout(() => {
          setFlipped([]);
          lockRef.current = false;
        }, 700);
      }
    }
  }

  const tip = WELLNESS_TIPS[moves % WELLNESS_TIPS.length];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-slate-50 p-4">
        <div className="flex flex-wrap gap-4 text-sm">
          <div>
            <span className="text-xs font-semibold text-slate-600 uppercase">Parejas</span>
            <p className="text-lg font-bold text-emerald-900">
              {matchedCount} / {MEMORY_SYMBOLS.length}
            </p>
          </div>
          <div>
            <span className="text-xs font-semibold text-slate-600 uppercase">Movimientos</span>
            <p className="text-lg font-bold text-slate-900">{moves}</p>
          </div>
          <div>
            <span className="text-xs font-semibold text-slate-600 uppercase">Tiempo</span>
            <p className="text-lg font-bold text-slate-900">{seconds} s</p>
          </div>
          {bestMoves !== null && (
            <div>
              <span className="text-xs font-semibold text-slate-600 uppercase">Mejor marca</span>
              <p className="text-lg font-bold text-amber-700">{bestMoves} mov.</p>
            </div>
          )}
        </div>
        <button
          type="button"
          onClick={resetGame}
          className="min-h-11 rounded-xl bg-emerald-900 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-800"
        >
          Nueva partida
        </button>
      </div>

      {won && (
        <div
          role="status"
          className="rounded-2xl border border-emerald-700 bg-emerald-50 p-5 text-emerald-950"
        >
          <p className="text-base font-bold">
            ¡Excelente memoria! Completaste el tablero en {moves} movimientos y {seconds} segundos.
          </p>
          <p className="mt-1 text-sm text-emerald-900">Consejo saludable: {tip}</p>
        </div>
      )}

      <div
        className="mx-auto grid max-w-lg grid-cols-4 gap-3"
        role="grid"
        aria-label="Tablero de Memoria Saludable HRA"
      >
        {cards.map((card) => {
          const isOpen = card.matched || flipped.includes(card.uid);
          return (
            <button
              key={card.uid}
              type="button"
              onClick={() => handleFlip(card.uid)}
              aria-label={isOpen ? card.label : 'Tarjeta oculta, pulsa para voltear'}
              aria-pressed={isOpen}
              className={`flex aspect-square flex-col items-center justify-center rounded-2xl border-2 text-center transition duration-200 ${
                card.matched
                  ? 'border-emerald-600 bg-emerald-50 text-emerald-950 shadow-inner'
                  : isOpen
                    ? 'scale-105 border-teal-700 bg-white text-slate-950 shadow-md'
                    : 'border-emerald-900/20 bg-gradient-to-br from-emerald-900 to-teal-800 text-white shadow-sm hover:-translate-y-0.5 hover:from-emerald-800 hover:to-teal-700'
              }`}
            >
              {isOpen ? (
                <>
                  <span className="text-2xl sm:text-3xl" aria-hidden="true">
                    {card.symbol}
                  </span>
                  <span className="mt-1 hidden text-[11px] font-semibold sm:block">
                    {card.label}
                  </span>
                </>
              ) : (
                <span className="text-xl font-bold opacity-85" aria-hidden="true">
                  HRA
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}

interface ActiveCell {
  index: number;
  kind: 'heart' | 'fruit' | 'star' | 'germ';
  symbol: string;
  points: number;
  label: string;
}

const REFLEX_ITEMS: ReadonlyArray<Omit<ActiveCell, 'index'>> = [
  { kind: 'heart', symbol: '💚', points: 10, label: 'Salud (+10)' },
  { kind: 'fruit', symbol: '🍊', points: 15, label: 'Vitamina C (+15)' },
  { kind: 'star', symbol: '⭐', points: 25, label: 'Bono bienestar (+25)' },
  { kind: 'germ', symbol: '🦠', points: -10, label: 'Evitar (-10)' },
];

function ReflexGame() {
  const [running, setRunning] = useState(false);
  const [timeLeft, setTimeLeft] = useState(30);
  const [score, setScore] = useState(0);
  const [bestScore, setBestScore] = useState(0);
  const [streak, setStreak] = useState(0);
  const [activeCell, setActiveCell] = useState<ActiveCell | null>(null);
  const [lastFeedback, setLastFeedback] = useState('Pulsa «Iniciar reto» para comenzar.');

  useEffect(() => {
    if (!running) return;
    if (timeLeft <= 0) {
      setRunning(false);
      setActiveCell(null);
      setBestScore((prev) => Math.max(prev, score));
      setLastFeedback(`¡Tiempo terminado! Lograste ${score} puntos.`);
      return;
    }
    const timer = window.setInterval(() => setTimeLeft((t) => t - 1), 1000);
    return () => window.clearInterval(timer);
  }, [running, timeLeft, score]);

  useEffect(() => {
    if (!running) return;
    const spawn = () => {
      const index = Math.floor(Math.random() * 9);
      const roll = Math.random();
      const item =
        roll < 0.45
          ? REFLEX_ITEMS[0]!
          : roll < 0.72
            ? REFLEX_ITEMS[1]!
            : roll < 0.84
              ? REFLEX_ITEMS[2]!
              : REFLEX_ITEMS[3]!;
      setActiveCell({ index, ...item });
    };
    spawn();
    const intervalMs = Math.max(550, 900 - Math.min(score, 250));
    const id = window.setInterval(spawn, intervalMs);
    return () => window.clearInterval(id);
  }, [running, score]);

  function startReflex() {
    setScore(0);
    setStreak(0);
    setTimeLeft(30);
    setRunning(true);
    setLastFeedback('¡Atrapa los íconos saludables y evita los virus!');
  }

  function tapCell(idx: number) {
    if (!running || !activeCell || activeCell.index !== idx) return;
    const nextStreak = activeCell.points > 0 ? streak + 1 : 0;
    const bonus = activeCell.points > 0 && nextStreak >= 3 ? 5 : 0;
    const delta = activeCell.points + bonus;
    setScore((s) => Math.max(0, s + delta));
    setStreak(nextStreak);
    setLastFeedback(
      delta > 0
        ? `+${delta} puntos${bonus ? ' (¡racha x3!)' : ''}`
        : '¡Cuidado con el virus! -10 puntos',
    );
    setActiveCell(null);
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-slate-50 p-4">
        <div className="flex flex-wrap gap-4 text-sm">
          <div>
            <span className="text-xs font-semibold text-slate-600 uppercase">Puntos</span>
            <p className="text-lg font-bold text-emerald-900">{score}</p>
          </div>
          <div>
            <span className="text-xs font-semibold text-slate-600 uppercase">Tiempo</span>
            <p className="text-lg font-bold text-slate-900">{timeLeft} s</p>
          </div>
          <div>
            <span className="text-xs font-semibold text-slate-600 uppercase">Racha</span>
            <p className="text-lg font-bold text-teal-800">{streak}</p>
          </div>
          <div>
            <span className="text-xs font-semibold text-slate-600 uppercase">Récord</span>
            <p className="text-lg font-bold text-amber-700">{bestScore}</p>
          </div>
        </div>
        <button
          type="button"
          onClick={startReflex}
          className="min-h-11 rounded-xl bg-emerald-900 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-800"
        >
          {running ? 'Reiniciar reto' : 'Iniciar reto (30 s)'}
        </button>
      </div>

      <p role="status" className="text-center text-sm font-semibold text-slate-800">
        {lastFeedback}
      </p>

      <div className="mx-auto grid max-w-sm grid-cols-3 gap-3">
        {Array.from({ length: 9 }, (_, idx) => {
          const item = activeCell?.index === idx ? activeCell : null;
          return (
            <button
              key={idx}
              type="button"
              disabled={!running}
              onClick={() => tapCell(idx)}
              aria-label={item ? item.label : `Casilla ${idx + 1} vacía`}
              className={`flex aspect-square flex-col items-center justify-center rounded-2xl border-2 transition ${
                item
                  ? item.kind === 'germ'
                    ? 'scale-105 border-red-600 bg-red-50 shadow-md'
                    : 'scale-105 border-emerald-600 bg-emerald-50 shadow-md'
                  : 'border-slate-200 bg-white'
              }`}
            >
              {item ? (
                <>
                  <span className="text-3xl sm:text-4xl" aria-hidden="true">
                    {item.symbol}
                  </span>
                  <span className="mt-1 text-[11px] font-bold text-slate-800">
                    {item.points > 0 ? `+${item.points}` : item.points}
                  </span>
                </>
              ) : (
                <span className="text-xs text-slate-300" aria-hidden="true">
                  •
                </span>
              )}
            </button>
          );
        })}
      </div>

      <p className="text-center text-xs text-slate-600">
        💚 +10 pts · 🍊 +15 pts · ⭐ +25 pts · 🦠 -10 pts (¡3 aciertos seguidos dan bono +5!)
      </p>
    </div>
  );
}

export function DistractionsPage() {
  const [tab, setTab] = useState<GameTab>('memory');

  return (
    <section aria-labelledby="distractions-heading" className="space-y-6">
      <header className="rounded-2xl border border-emerald-900/15 bg-gradient-to-br from-teal-900 via-emerald-900 to-cyan-900 p-6 text-white shadow-md sm:p-8">
        <div className="max-w-2xl space-y-2">
          <span className="inline-flex items-center rounded-full bg-white/15 px-3 py-1 text-xs font-semibold tracking-wide text-emerald-50 uppercase">
            Sala de espera interactiva · HRA
          </span>
          <h1 id="distractions-heading" className="text-2xl font-bold sm:text-3xl">
            Distracciones
          </h1>
          <p className="text-sm leading-relaxed text-emerald-50/90 sm:text-base">
            Relájate mientras esperas tu consulta con nuestros mini-juegos saludables. Son rápidos,
            entretenidos y funcionan desde el celular o la computadora.
          </p>
        </div>
      </header>

      <div className="space-y-5 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs sm:p-6">
        <div className="flex flex-wrap gap-2" role="tablist" aria-label="Elegir juego">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'memory'}
            onClick={() => setTab('memory')}
            className={`min-h-11 rounded-xl px-4 py-2 text-sm font-semibold transition ${
              tab === 'memory'
                ? 'bg-emerald-900 text-white shadow-xs'
                : 'border border-slate-300 bg-slate-50 text-slate-800 hover:bg-slate-100'
            }`}
          >
            Memoria Saludable (4×4)
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'reflex'}
            onClick={() => setTab('reflex')}
            className={`min-h-11 rounded-xl px-4 py-2 text-sm font-semibold transition ${
              tab === 'reflex'
                ? 'bg-emerald-900 text-white shadow-xs'
                : 'border border-slate-300 bg-slate-50 text-slate-800 hover:bg-slate-100'
            }`}
          >
            Atrapa la Salud (30 s)
          </button>
        </div>

        {tab === 'memory' ? <MemoryGame /> : <ReflexGame />}
      </div>
    </section>
  );
}
