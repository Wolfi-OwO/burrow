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

const LAYOUT: Layout = {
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
            files: ['id.pdf', 'letter.pdf'],
            tunnel: 'M380 30C380 210 392 356 486 484',
        },
    ],
};

/** What can arrive in each room, in the order of the rooms: cats, the trip, invoices, scans. */
const INCOMING: readonly (readonly string[])[] = [
    ['kitten.heic', 'tabby.jpg', 'whiskers.png'],
    ['beach_2.jpg', 'walk.gpx', 'surf.mp4'],
    ['water.pdf', 'phone.pdf', 'budget.xlsx'],
    ['passport.pdf', 'letter.pdf', 'contract.pdf'],
];
const PICTURE = /\.(jpe?g|png|heic)$/i;
const CAT = /^(luna|nap|box|kitten|tabby|whiskers)\./;
const pickFrom = <T,>(list: readonly T[]): T => list[Math.floor(Math.random() * list.length)] as T;

function FileMark({ name, size }: { name: string; size: number }): ReactNode {
    if (!PICTURE.test(name)) {
        return (
            <g transform={`translate(${String(-size / 2)} ${String((-size * 2) / 3)})`}>
                <TypeIcon name={name} mime="" size={size} />
            </g>
        );
    }
    const w = size * 1.25;
    const h = size;
    return (
        <svg x={-w / 2} y={-h / 2} width={w} height={h} viewBox="0 0 40 32" aria-hidden="true">
            {CAT.test(name) ? <CatPicture /> : <BeachPicture />}
        </svg>
    );
}

function CatPicture(): ReactNode {
    return (
        <>
            <rect width="40" height="32" rx="5" fill="#f2d7c2" />
            <path d="M11 24V7l6 6h6l6-6v17a9 8 0 0 1-18 0Z" fill="#8a5a3c" />
            <circle cx="16" cy="19" r="1.8" fill="#fdf3e4" />
            <circle cx="24" cy="19" r="1.8" fill="#fdf3e4" />
            <path d="M18.5 23h3L20 25Z" fill="#f29b86" />
        </>
    );
}

function BeachPicture(): ReactNode {
    return (
        <>
            <rect width="40" height="32" rx="5" fill="#9fc3d9" />
            <circle cx="30" cy="9" r="5" fill="#fbe6b0" />
            <path d="M0 18h40v7H0Z" fill="#2f7f9e" />
            <path d="M0 23c12-4 26 2 40 0v4a5 5 0 0 1-5 5H5a5 5 0 0 1-5-5Z" fill="#e7c68d" />
        </>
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

export function BurrowScene({ state }: { state: RoomState }): ReactNode {
    const layout = LAYOUT;
    const [flights, setFlights] = useState<Flight[]>([]);
    const [counts, setCounts] = useState(() => layout.rooms.map((room) => room.files.length));
    const still = useMediaQuery('(prefers-reduced-motion: reduce)');
    const next = useRef(0);

    // Random room, file, speed and pause, so it never reads as a loop.
    useEffect(() => {
        if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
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
                    file: pickFrom(INCOMING[room] ?? []),
                    duration: 1600 + Math.random() * 1400,
                };
                setFlights((now) => [...now.slice(-3), flight]);
            }
            timer = window.setTimeout(send, 700 + Math.random() * 2200);
        };
        timer = window.setTimeout(send, 400);
        return () => window.clearTimeout(timer);
    }, []);

    const landed = (flight: Flight): void => {
        setFlights((now) => now.filter((f) => f.id !== flight.id));
        setCounts((now) => now.map((n, i) => (i === flight.room ? n + 1 : n)));
    };

    const { rx, ry, icon } = layout.size;
    return (
        <svg
            className={`burrow-scene is-${state}`}
            viewBox={layout.box}
            preserveAspectRatio="xMaxYMin meet"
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
    );
}
