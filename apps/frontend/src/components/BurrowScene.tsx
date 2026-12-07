import type { ReactNode } from 'react';
import type * as THREE from 'three';
import { Scene3D, type SceneBuilder } from './Scene3D.tsx';

// Clay arch with floating file cards: the burrow's mouth, with the files the sorter will carry in.
const CARDS = [
    { color: 0xf3d2a2, x: -2.9, y: 0.9, z: 0.4, tilt: 0.25 },
    { color: 0xd9a58a, x: -1.6, y: 2.2, z: 0.9, tilt: -0.2 },
    { color: 0xefe4cf, x: 1.9, y: 1.9, z: 0.6, tilt: 0.3 },
    { color: 0xc98a64, x: 3.0, y: 0.6, z: 0.2, tilt: -0.28 },
    { color: 0xf0c6a8, x: 0.2, y: 2.9, z: 0.1, tilt: 0.1 },
];

const buildBurrow: SceneBuilder = ({ THREE, scene, camera }) => {
    const root = new THREE.Group();
    root.position.y = -0.9;
    scene.add(root);

    const clay = new THREE.MeshPhysicalMaterial({
        color: 0xb4542f,
        roughness: 0.5,
        clearcoat: 0.35,
        clearcoatRoughness: 0.4,
        sheen: 1,
        sheenColor: new THREE.Color(0xffc9a8),
        sheenRoughness: 0.5,
    });
    const arch = new THREE.Mesh(new THREE.TorusGeometry(1.9, 0.62, 48, 192, Math.PI), clay);
    arch.position.y = 0.2;
    root.add(arch);
    for (const side of [-1, 1]) {
        const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.62, 0.62, 0.9, 64), clay);
        leg.position.set(side * 1.9, -0.25, 0);
        root.add(leg);
    }
    // The dark opening, seen through the arch.
    const hole = new THREE.Mesh(
        new THREE.CircleGeometry(1.9, 128, 0, Math.PI),
        new THREE.MeshBasicMaterial({ color: 0x2a1812 }),
    );
    hole.position.set(0, 0.2, -0.05);
    root.add(hole);
    const hollowBase = new THREE.Mesh(
        new THREE.PlaneGeometry(3.8, 0.9),
        new THREE.MeshBasicMaterial({ color: 0x2a1812 }),
    );
    hollowBase.position.set(0, -0.25, -0.05);
    root.add(hollowBase);

    // A soft contact shadow instead of a floor slab, so the scene has no hard edge against the page.
    const shadowCanvas = document.createElement('canvas');
    shadowCanvas.width = shadowCanvas.height = 256;
    const shadowCtx = shadowCanvas.getContext('2d');
    if (shadowCtx) {
        const gradient = shadowCtx.createRadialGradient(128, 128, 0, 128, 128, 128);
        gradient.addColorStop(0, 'rgba(60,30,15,0.38)');
        gradient.addColorStop(1, 'rgba(60,30,15,0)');
        shadowCtx.fillStyle = gradient;
        shadowCtx.fillRect(0, 0, 256, 256);
    }
    const shadowTexture = new THREE.CanvasTexture(shadowCanvas);
    const shadow = new THREE.Mesh(
        new THREE.PlaneGeometry(8.5, 4.2),
        new THREE.MeshBasicMaterial({ map: shadowTexture, transparent: true, depthWrite: false }),
    );
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.y = -0.72;
    root.add(shadow);

    const cardShape = (() => {
        const w = 0.78,
            h = 1.02,
            r = 0.12,
            shape = new THREE.Shape();
        shape.moveTo(-w + r, -h);
        shape.lineTo(w - r, -h);
        shape.quadraticCurveTo(w, -h, w, -h + r);
        shape.lineTo(w, h - r);
        shape.quadraticCurveTo(w, h, w - r, h);
        shape.lineTo(-w + r, h);
        shape.quadraticCurveTo(-w, h, -w, h - r);
        shape.lineTo(-w, -h + r);
        shape.quadraticCurveTo(-w, -h, -w + r, -h);
        return shape;
    })();
    const cardGeometry = new THREE.ExtrudeGeometry(cardShape, {
        depth: 0.08,
        bevelEnabled: true,
        bevelSize: 0.04,
        bevelThickness: 0.04,
        bevelSegments: 6,
        curveSegments: 24,
    });
    const lineGeometry = new THREE.BoxGeometry(0.9, 0.07, 0.02);
    const lineMaterial = new THREE.MeshStandardMaterial({ color: 0x8c4a2c, roughness: 0.6 });
    const cards = CARDS.map((spec, i) => {
        const group = new THREE.Group();
        group.add(
            new THREE.Mesh(
                cardGeometry,
                new THREE.MeshPhysicalMaterial({
                    color: spec.color,
                    roughness: 0.4,
                    clearcoat: 0.6,
                }),
            ),
        );
        for (let line = 0; line < 3; line++) {
            const bar = new THREE.Mesh(lineGeometry, lineMaterial);
            bar.position.set(0, 0.35 - line * 0.28, 0.14);
            bar.scale.x = line === 2 ? 0.55 : 1;
            group.add(bar);
        }
        group.scale.setScalar(0.62);
        root.add(group);
        return { group, spec, phase: i * 1.3 };
    });

    const key = new THREE.DirectionalLight(0xfff1de, 2.4);
    key.position.set(-4, 6, 6);
    scene.add(key);
    camera.position.set(0, 2.2, 10.5);
    camera.lookAt(0, 0.9, 0);

    return {
        update(time, pointer) {
            root.rotation.y = pointer.x * 0.4;
            root.rotation.x = -pointer.y * 0.1;
            for (const { group, spec, phase } of cards) {
                group.position.set(spec.x, spec.y + Math.sin(time * 0.9 + phase) * 0.16, spec.z);
                group.rotation.set(
                    0,
                    Math.sin(time * 0.5 + phase) * 0.45,
                    spec.tilt + Math.sin(time * 0.6 + phase) * 0.06,
                );
            }
        },
        dispose() {
            shadowTexture.dispose();
            root.traverse((object) => {
                if (object instanceof THREE.Mesh) {
                    object.geometry.dispose();
                    (object.material as THREE.Material).dispose();
                }
            });
        },
    };
};

export function BurrowScene({ fallback, className }: { fallback?: ReactNode; className?: string }) {
    return <Scene3D build={buildBurrow} fallback={fallback ?? null} className={className} />;
}
