import { useEffect, useRef, useState, type ReactNode } from 'react';
import type * as THREE from 'three';

export type ThreeModule = typeof import('three');

export interface SceneHandle {
    /** Called every frame with elapsed seconds and the pointer in -1..1 across the canvas. */
    update: (time: number, pointer: { x: number; y: number }) => void;
    dispose: () => void;
}

export type SceneBuilder = (ctx: {
    THREE: ThreeModule;
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    renderer: THREE.WebGLRenderer;
}) => SceneHandle;

// A 4K frame is 3840 x 2160 pixels. The renderer may use up to that many pixels per canvas, so a
// large canvas on a 4K display is rendered at the panel's native resolution instead of being
// upscaled, while a small hero never pays for more than the device pixel ratio gives it.
const PIXEL_BUDGET = 3840 * 2160;

function pixelRatioFor(width: number, height: number): number {
    const wanted = Math.min(window.devicePixelRatio || 1, 3);
    const affordable = Math.sqrt(PIXEL_BUDGET / Math.max(1, width * height));
    return Math.max(1, Math.min(wanted, affordable));
}

function hasWebGl(): boolean {
    try {
        const canvas = document.createElement('canvas');
        return Boolean(canvas.getContext('webgl2') ?? canvas.getContext('webgl'));
    } catch {
        return false;
    }
}

/**
 * Decorative WebGL scene. three.js is loaded on first mount so the pages that never show a scene
 * do not pay for it. Without WebGL, or while the chunk loads, `fallback` is shown. With
 * prefers-reduced-motion the scene renders one still frame instead of animating.
 */
export function Scene3D({
    build,
    fallback,
    className,
}: {
    build: SceneBuilder;
    fallback: ReactNode;
    className?: string;
}) {
    const host = useRef<HTMLDivElement>(null);
    const [ready, setReady] = useState(false);

    useEffect(() => {
        const el = host.current;
        if (!el || !hasWebGl()) return;
        let disposed = false;
        let frame = 0;
        let cleanup = () => {};

        void (async () => {
            const [THREE, { RoomEnvironment }] = await Promise.all([
                import('three'),
                import('three/examples/jsm/environments/RoomEnvironment.js'),
            ]);
            if (disposed) return;

            const renderer = new THREE.WebGLRenderer({
                antialias: true,
                alpha: true,
                powerPreference: 'high-performance',
            });
            renderer.outputColorSpace = THREE.SRGBColorSpace;
            renderer.toneMapping = THREE.ACESFilmicToneMapping;
            renderer.toneMappingExposure = 1.05;
            renderer.domElement.setAttribute('aria-hidden', 'true');
            renderer.domElement.style.cssText = 'display:block;width:100%;height:100%';
            el.appendChild(renderer.domElement);

            const scene = new THREE.Scene();
            const pmrem = new THREE.PMREMGenerator(renderer);
            const environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
            scene.environment = environment;
            const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 100);
            camera.position.set(0, 0, 9);

            const handle = build({ THREE, scene, camera, renderer });
            const pointer = { x: 0, y: 0 };
            const target = { x: 0, y: 0 };
            const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
            let visible = true;

            const resize = () => {
                const { width, height } = el.getBoundingClientRect();
                if (width < 1 || height < 1) return;
                renderer.setPixelRatio(pixelRatioFor(width, height));
                renderer.setSize(width, height, false);
                camera.aspect = width / height;
                camera.updateProjectionMatrix();
            };
            const observer = new ResizeObserver(resize);
            observer.observe(el);
            resize();

            const onMove = (event: PointerEvent) => {
                const rect = el.getBoundingClientRect();
                target.x = ((event.clientX - rect.left) / rect.width - 0.5) * 2;
                target.y = -((event.clientY - rect.top) / rect.height - 0.5) * 2;
            };
            window.addEventListener('pointermove', onMove, { passive: true });

            const clock = new THREE.Clock();
            const render = () => {
                pointer.x += (target.x - pointer.x) * 0.06;
                pointer.y += (target.y - pointer.y) * 0.06;
                handle.update(
                    reduced ? 0 : clock.getElapsedTime(),
                    reduced ? { x: 0, y: 0 } : pointer,
                );
                renderer.render(scene, camera);
            };
            const loop = () => {
                if (disposed) return;
                if (visible) render();
                frame = requestAnimationFrame(loop);
            };

            const io = new IntersectionObserver(([entry]) => {
                visible = entry?.isIntersecting ?? true;
            });
            io.observe(el);

            render();
            setReady(true);
            if (!reduced) frame = requestAnimationFrame(loop);

            cleanup = () => {
                cancelAnimationFrame(frame);
                observer.disconnect();
                io.disconnect();
                window.removeEventListener('pointermove', onMove);
                handle.dispose();
                environment.dispose();
                pmrem.dispose();
                renderer.dispose();
                renderer.domElement.remove();
            };
        })();

        return () => {
            disposed = true;
            cleanup();
        };
    }, [build]);

    return (
        <div className={className} style={{ position: 'relative' }}>
            <div
                ref={host}
                style={{
                    position: 'absolute',
                    inset: 0,
                    opacity: ready ? 1 : 0,
                    transition: 'opacity 600ms ease',
                }}
            />
            {!ready && (
                <div
                    style={{
                        position: 'absolute',
                        inset: 0,
                        display: 'grid',
                        placeItems: 'center',
                    }}
                >
                    {fallback}
                </div>
            )}
        </div>
    );
}
