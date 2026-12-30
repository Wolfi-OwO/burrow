import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';

import { useMediaQuery } from '../lib/useMediaQuery.ts';
import { TypeIcon } from './TypeIcon.tsx';

/**
 * The sign-in page's picture: the form is the door of a burrow and the rooms lie either side of it. Files leave the
 * door and travel down a tunnel into the room they belong in, which is what the sorter does.
 */

export type RoomState = 'idle' | 'ready' | 'busy' | 'error';

interface Room {
    name: string;
    x: number;
    y: number;
    files: readonly string[];
    tunnel: string;
    /** Which list of arrivals belongs here. */
    kind: number;
}

/** Drawn 400 by 600; the inner edge, next to the form, is where every tunnel starts. */
const SIDES: Record<'left' | 'right', readonly Room[]> = {
    left: [
        {
            name: 'Cats',
            x: 170,
            y: 150,
            kind: 0,
            files: ['luna.jpg', 'nap.heic', 'box.png'],
            tunnel: 'M460 300C330 300 330 150 170 150',
        },
        {
            name: 'Invoices',
            x: 200,
            y: 440,
            kind: 2,
            files: ['power.pdf', 'rent.pdf', 'q3.xlsx'],
            tunnel: 'M460 300C340 300 350 440 200 440',
        },
    ],
    right: [
        {
            name: 'Summer trip',
            x: 230,
            y: 164,
            kind: 1,
            files: ['beach.jpg', 'route.gpx'],
            tunnel: 'M-60 300C70 300 70 164 230 164',
        },
        {
            name: 'Scans',
            x: 200,
            y: 452,
            kind: 3,
            files: ['id.pdf', 'letter.pdf'],
            tunnel: 'M-60 300C60 300 50 452 200 452',
        },
    ],
};
const RADIUS = { rx: 108, ry: 70 };
const ICON = 34;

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

export function BurrowScene({
    side,
    state,
}: {
    side: 'left' | 'right';
    state: RoomState;
}): ReactNode {
    const rooms = SIDES[side];
    const [flights, setFlights] = useState<Flight[]>([]);
    const [counts, setCounts] = useState(() => rooms.map((room) => room.files.length));
    const still = useMediaQuery('(prefers-reduced-motion: reduce)');
    const next = useRef(0);

    // Random room, file, speed and pause, so the two sides never fall into a shared beat.
    useEffect(() => {
        if (still) return;
        let timer = 0;
        const send = (): void => {
            if (!document.hidden) {
                const room = Math.random() < 0.5 ? 0 : 1;
                next.current += 1;
                const flight = {
                    id: next.current,
                    room,
                    file: pickFrom(INCOMING[(SIDES[side][room] as Room).kind] ?? []),
                    duration: 1800 + Math.random() * 1500,
                };
                setFlights((now) => [...now.slice(-2), flight]);
            }
            timer = window.setTimeout(send, 1300 + Math.random() * 2600);
        };
        timer = window.setTimeout(send, 300 + Math.random() * 900);
        return () => window.clearTimeout(timer);
    }, [side, still]);

    const landed = (flight: Flight): void => {
        setFlights((now) => now.filter((f) => f.id !== flight.id));
        setCounts((now) => now.map((n, i) => (i === flight.room ? n + 1 : n)));
    };

    return (
        <svg
            className={`burrow-scene is-${side} is-${state}`}
            viewBox="0 0 400 600"
            preserveAspectRatio={side === 'left' ? 'xMaxYMid meet' : 'xMinYMid meet'}
            role="img"
            aria-label={`Files travelling into the folders ${rooms.map((r) => r.name).join(' and ')}`}
        >
            <g className="tunnels">
                {rooms.map((room) => (
                    <path key={room.name} d={room.tunnel} />
                ))}
            </g>
            {rooms.map((room) => (
                <path key={room.name} className="home-light" d={room.tunnel} />
            ))}
            {rooms.map((room, i) => (
                <g key={room.name} className="chamber">
                    <ellipse cx={room.x} cy={room.y} rx={RADIUS.rx} ry={RADIUS.ry} />
                    {room.files.map((file, k) => (
                        <g
                            key={file}
                            transform={`translate(${String(room.x + (k - (room.files.length - 1) / 2) * ICON * 1.45)} ${String(room.y - 10)}) rotate(${String((k % 2 ? 1 : -1) * 5)})`}
                        >
                            <FileMark name={file} size={ICON} />
                        </g>
                    ))}
                    <text x={room.x} y={room.y + RADIUS.ry * 0.64}>
                        {room.name} <tspan key={counts[i]}>{counts[i]}</tspan>
                    </text>
                </g>
            ))}
            {flights.map((flight) => (
                <Falling
                    key={flight.id}
                    d={(rooms[flight.room] as Room).tunnel}
                    file={flight.file}
                    size={ICON}
                    duration={flight.duration}
                    done={() => landed(flight)}
                />
            ))}
        </svg>
    );
}
