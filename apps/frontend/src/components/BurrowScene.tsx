import { Pause, Play } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';

import { useMediaQuery } from '../lib/useMediaQuery.ts';
import { TypeIcon } from './TypeIcon.tsx';

/**
 * The sign-in page's picture: a cut through the burrow. Files come in at the top and tumble down to the room they
 * belong in, which is what the sorter does. One tunnel leads off to the right, into the form: that is your room.
 */

export type RoomState = 'idle' | 'ready' | 'busy' | 'error';

interface Room {
    name: string;
    x: number;
    y: number;
    files: readonly string[];
    tunnel: string;
}

interface Layout {
    box: string;
    ground: string;
    mouth: { x: number; y: number };
    rooms: readonly Room[];
    home: string;
    size: { rx: number; ry: number; icon: number };
}

const WIDE: Layout = {
    box: '0 0 760 600',
    ground: 'M-900 46H300C340 46 346 8 380 8S420 46 460 46H1700',
    mouth: { x: 380, y: 30 },
    size: { rx: 108, ry: 66, icon: 30 },
    home: 'M380 30C380 150 402 250 440 300S600 322 900 322',
    rooms: [
        {
            name: 'Cats',
            x: 140,
            y: 182,
            files: ['luna.jpg', 'nap.heic', 'box.png'],
            tunnel: 'M380 30C380 120 290 182 140 182',
        },
        {
            name: 'Summer trip',
            x: 612,
            y: 176,
            files: ['beach.jpg', 'route.gpx'],
            tunnel: 'M380 30C380 116 470 176 612 176',
        },
        {
            name: 'Invoices',
            x: 170,
            y: 440,
            files: ['power.pdf', 'rent.pdf', 'q3.xlsx'],
            tunnel: 'M380 30C380 200 372 440 170 440',
        },
        {
            name: 'Scans',
            x: 486,
            y: 484,
            files: ['id.pdf', 'note.jpg'],
            tunnel: 'M380 30C380 210 392 356 486 484',
        },
    ],
};

const COMPACT: Layout = {
    box: '0 0 360 190',
    ground: 'M-900 24H138C158 24 160 4 180 4S202 24 222 24H1300',
    mouth: { x: 180, y: 16 },
    size: { rx: 52, ry: 33, icon: 19 },
    home: 'M180 16C180 90 180 130 180 240',
    rooms: [
        {
            name: 'Cats',
            x: 62,
            y: 76,
            files: ['luna.jpg', 'box.png'],
            tunnel: 'M180 16C180 60 130 76 62 76',
        },
        {
            name: 'Trips',
            x: 298,
            y: 76,
            files: ['beach.jpg', 'route.gpx'],
            tunnel: 'M180 16C180 60 230 76 298 76',
        },
        {
            name: 'Invoices',
            x: 92,
            y: 146,
            files: ['power.pdf', 'q3.xlsx'],
            tunnel: 'M180 16C180 100 160 146 92 146',
        },
        {
            name: 'Scans',
            x: 268,
            y: 146,
            files: ['id.pdf'],
            tunnel: 'M180 16C180 100 200 146 268 146',
        },
    ],
};

const INCOMING = [
    'IMG_4210.jpg',
    'ticket.pdf',
    'budget.csv',
    'kitten.heic',
    'walk.gpx',
    'letter.docx',
    'clip.mp4',
];
const PICTURE = /\.(jpe?g|png|heic)$/i;
/** Hues for the little landscapes that stand for pictures, the same family the app's own seed pictures use. */
const SKIES = ['#9fc3d9', '#d9c6df', '#bfe0d3', '#ebb79a', '#31466b'];

const pickFrom = <T,>(list: readonly T[]): T => list[Math.floor(Math.random() * list.length)] as T;

function FileMark({ name, size }: { name: string; size: number }): ReactNode {
    if (!PICTURE.test(name)) {
        return (
            <g transform={`translate(${String(-size / 2)} ${String((-size * 2) / 3)})`}>
                <TypeIcon name={name} mime="" size={size} />
            </g>
        );
    }
    const sky = SKIES[[...name].reduce((sum, c) => sum + c.charCodeAt(0), 0) % SKIES.length];
    const w = size * 1.25;
    const h = size;
    return (
        <svg x={-w / 2} y={-h / 2} width={w} height={h} viewBox="0 0 40 32" aria-hidden="true">
            <rect width="40" height="32" rx="5" fill={sky} />
            <circle cx="11" cy="10" r="5" fill="#fbe6b0" />
            <path
                d="M0 22c9-7 17-6 25-1s10 3 15 0v6a5 5 0 0 1-5 5H5a5 5 0 0 1-5-5Z"
                fill="#5a7d5a"
            />
            <path d="M0 28c12-6 25-2 40-1a5 5 0 0 1-5 5H5a5 5 0 0 1-5-4Z" fill="#1f2b24" />
        </svg>
    );
}

/** One file on its way down. The curve is sampled once, so the browser only has to move a finished shape. */
function Falling(props: {
    d: string;
    file: string;
    size: number;
    duration: number;
    done: () => void;
}): ReactNode {
    const ref = useRef<SVGGElement>(null);
    useLayoutEffect(() => {
        const node = ref.current;
        if (!node) return;
        const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        path.setAttribute('d', props.d);
        const length = path.getTotalLength();
        const lean = Math.random() * 30 - 15;
        const frames = Array.from({ length: 25 }, (_, i) => {
            const t = i / 24;
            const at = path.getPointAtLength(t * length);
            return {
                transform: `translate(${String(at.x)}px, ${String(at.y)}px) rotate(${String(Math.sin(t * Math.PI * 2) * lean)}deg)`,
                opacity: t === 0 ? 0 : t === 1 ? 0 : 1,
            };
        });
        const run = node.animate(frames, {
            duration: props.duration,
            easing: 'cubic-bezier(0.45, 0.05, 0.4, 1)',
            fill: 'both',
        });
        run.onfinish = props.done;
        return () => run.cancel();
    }, []);
    return (
        <g ref={ref} className="falling">
            <FileMark name={props.file} size={props.size} />
        </g>
    );
}

interface Flight {
    id: number;
    room: number;
    file: string;
    duration: number;
}

export function BurrowScene({ compact, state }: { compact: boolean; state: RoomState }): ReactNode {
    const layout = compact ? COMPACT : WIDE;
    const [flights, setFlights] = useState<Flight[]>([]);
    const [counts, setCounts] = useState(() => layout.rooms.map((room) => room.files.length));
    const [paused, setPaused] = useState(false);
    const still = useMediaQuery('(prefers-reduced-motion: reduce)');
    const next = useRef(0);

    // Random room, file, speed and pause, so it never reads as a loop.
    useEffect(() => {
        if (paused || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
        let timer = 0;
        let last = -1;
        const send = (): void => {
            if (!document.hidden) {
                const open = [0, 1, 2, 3].filter((i) => i !== last);
                const room = pickFrom(open);
                last = room;
                next.current += 1;
                const flight = {
                    id: next.current,
                    room,
                    file: pickFrom(INCOMING),
                    duration: 1600 + Math.random() * 1400,
                };
                setFlights((now) => [...now.slice(-3), flight]);
            }
            timer = window.setTimeout(send, 700 + Math.random() * 2200);
        };
        timer = window.setTimeout(send, 400);
        return () => window.clearTimeout(timer);
    }, [paused]);

    const landed = (flight: Flight): void => {
        setFlights((now) => now.filter((f) => f.id !== flight.id));
        setCounts((now) => now.map((n, i) => (i === flight.room ? n + 1 : n)));
    };

    const { rx, ry, icon } = layout.size;
    return (
        <>
            <svg
                className={`burrow-scene is-${state}`}
                viewBox={layout.box}
                preserveAspectRatio={compact ? 'xMidYMax meet' : 'xMaxYMin meet'}
                role="img"
                aria-label="A cut through a burrow: files travel down tunnels into the rooms where they belong"
            >
                <path className="ground" d={layout.ground} />
                <g className="tunnels">
                    {layout.rooms.map((room) => (
                        <path key={room.name} d={room.tunnel} />
                    ))}
                    <path d={layout.home} />
                </g>
                <path className="home-light" d={layout.home} />
                <ellipse
                    className="mouth"
                    cx={layout.mouth.x}
                    cy={layout.mouth.y}
                    rx={rx * 0.3}
                    ry={ry * 0.16}
                />
                {layout.rooms.map((room, i) => (
                    <g key={room.name} className="chamber">
                        <ellipse cx={room.x} cy={room.y} rx={rx} ry={ry} />
                        {room.files.map((file, k) => (
                            <g
                                key={file}
                                transform={`translate(${String(room.x + (k - (room.files.length - 1) / 2) * icon * 1.45)} ${String(room.y - ry * 0.14)}) rotate(${String((k % 2 ? 1 : -1) * 5)})`}
                            >
                                <FileMark name={file} size={icon} />
                            </g>
                        ))}
                        <text x={room.x} y={room.y + ry * 0.62}>
                            {room.name} <tspan key={counts[i]}>{counts[i]}</tspan>
                        </text>
                    </g>
                ))}
                {flights.map((flight) => (
                    <Falling
                        key={flight.id}
                        d={(layout.rooms[flight.room] as Room).tunnel}
                        file={flight.file}
                        size={icon}
                        duration={flight.duration}
                        done={() => landed(flight)}
                    />
                ))}
                {state === 'busy' && !still ? (
                    <Falling
                        d={layout.home}
                        file="you.jpg"
                        size={icon}
                        duration={900}
                        done={() => undefined}
                    />
                ) : null}
            </svg>
            <button
                type="button"
                className="scene-pause"
                aria-pressed={paused}
                aria-label={paused ? 'Play the animation' : 'Pause the animation'}
                onClick={() => {
                    setFlights([]);
                    setPaused(!paused);
                }}
            >
                {paused ? (
                    <Play size={16} aria-hidden="true" />
                ) : (
                    <Pause size={16} aria-hidden="true" />
                )}
            </button>
        </>
    );
}
