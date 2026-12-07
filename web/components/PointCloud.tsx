"use client";

import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { Point } from "@/lib/sketchLine";
import type { Surface } from "@/lib/surface";

const NEAR_HUE = 0.08;
const FAR_HUE = 0.58;
const POINT_SIZE_CM = 1;

const MODES = ["Points", "Surface", "Both"] as const;
type Mode = (typeof MODES)[number];

type View = {
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  points: THREE.Points;
  surface: THREE.Mesh;
};

// Positions and distance colours (near is warm, far is cool) for a set of points.
function writePoints(geometry: THREE.BufferGeometry, points: Point[]) {
  const positions = new Float32Array(points.length * 3);
  const colors = new Float32Array(points.length * 3);
  const cms = points.map((p) => p.cm);
  const min = Math.min(...cms);
  const span = Math.max(...cms) - min || 1;
  const color = new THREE.Color();
  points.forEach((p, i) => {
    positions.set([p.x, p.y, p.z], i * 3);
    const t = (p.cm - min) / span;
    color.setHSL(NEAR_HUE + (FAR_HUE - NEAR_HUE) * t, 0.85, 0.6);
    colors.set([color.r, color.g, color.b], i * 3);
  });
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  geometry.computeBoundingSphere();
}

function writeSurface(geometry: THREE.BufferGeometry, surface: Surface) {
  writePoints(geometry, surface.points);
  geometry.setIndex(surface.triangles);
  geometry.computeVertexNormals();
}

export function PointCloud({ points, surface }: { points: Point[]; surface: Surface }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<View | null>(null);
  const [failed, setFailed] = useState(false);
  const [mode, setMode] = useState<Mode>("Both");
  const [spin, setSpin] = useState(false);

  useEffect(() => {
    const host = hostRef.current!;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true });
    } catch {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- only known once creation fails
      setFailed(true);
      return;
    }
    renderer.setPixelRatio(window.devicePixelRatio);
    host.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0b0d10);
    const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 1000);
    camera.position.set(60, 30, -20);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(0, 0, 40);
    controls.enableDamping = true;

    const grid = new THREE.GridHelper(160, 16, 0x39414d, 0x20252c);
    grid.position.set(0, -40, 40);
    scene.add(grid);
    const marker = new THREE.Mesh(
      new THREE.SphereGeometry(1.5),
      new THREE.MeshBasicMaterial({ color: 0xffffff }),
    );
    scene.add(marker);

    const cloud = new THREE.Points(
      new THREE.BufferGeometry(),
      new THREE.PointsMaterial({ size: POINT_SIZE_CM, vertexColors: true }),
    );
    scene.add(cloud);

    // The surface is lit from the camera, so its shape reads from any angle.
    const mesh = new THREE.Mesh(
      new THREE.BufferGeometry(),
      new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide, roughness: 0.8 }),
    );
    scene.add(mesh);
    scene.add(new THREE.AmbientLight(0xffffff, 0.7));
    const headlight = new THREE.DirectionalLight(0xffffff, 2);
    scene.add(headlight, headlight.target);

    viewRef.current = { camera, controls, points: cloud, surface: mesh };

    const resize = new ResizeObserver(() => {
      const { clientWidth: w, clientHeight: h } = host;
      if (!w || !h) return;
      renderer.setSize(w, h);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    });
    resize.observe(host);

    renderer.setAnimationLoop(() => {
      controls.update();
      headlight.position.copy(camera.position);
      headlight.target.position.copy(controls.target);
      renderer.render(scene, camera);
    });

    return () => {
      viewRef.current = null;
      renderer.setAnimationLoop(null);
      resize.disconnect();
      controls.dispose();
      cloud.geometry.dispose();
      (cloud.material as THREE.Material).dispose();
      mesh.geometry.dispose();
      mesh.material.dispose();
      grid.dispose();
      marker.geometry.dispose();
      marker.material.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, []);

  useEffect(() => {
    if (viewRef.current) writePoints(viewRef.current.points.geometry, points);
  }, [points]);

  useEffect(() => {
    if (viewRef.current) writeSurface(viewRef.current.surface.geometry, surface);
  }, [surface]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.points.visible = mode !== "Surface";
    view.surface.visible = mode !== "Points";
  }, [mode]);

  useEffect(() => {
    if (viewRef.current) viewRef.current.controls.autoRotate = spin;
  }, [spin]);

  const fitView = () => {
    const view = viewRef.current;
    const sphere = view?.points.geometry.boundingSphere;
    if (!view || !sphere || points.length === 0) return;
    const direction = view.camera.position.clone().sub(view.controls.target).normalize();
    view.controls.target.copy(sphere.center);
    view.camera.position
      .copy(sphere.center)
      .addScaledVector(direction, Math.max(sphere.radius * 3, 20));
  };

  return (
    <div className="relative h-full min-h-[60vh] overflow-hidden rounded-lg border border-zinc-800">
      <div ref={hostRef} className="absolute inset-0" data-testid="point-cloud" />
      {failed ? (
        <p className="absolute inset-0 flex items-center justify-center p-6 text-center text-sm text-zinc-300">
          This browser couldn&apos;t start 3D graphics (WebGL), so the scan can&apos;t be
          shown. You can still scan and save it.
        </p>
      ) : (
        <>
          <div className="absolute left-3 top-3 flex overflow-hidden rounded-md border border-zinc-700">
            {MODES.map((m) => (
              <button
                key={m}
                type="button"
                aria-pressed={mode === m}
                onClick={() => setMode(m)}
                className={`px-3 py-1.5 text-sm ${
                  mode === m
                    ? "bg-amber-500 font-medium text-zinc-950"
                    : "bg-zinc-800 text-zinc-100 hover:bg-zinc-700"
                }`}
              >
                {m}
              </button>
            ))}
            <button
              type="button"
              aria-pressed={spin}
              onClick={() => setSpin((on) => !on)}
              className={`border-l border-zinc-700 px-3 py-1.5 text-sm ${
                spin
                  ? "bg-amber-500 font-medium text-zinc-950"
                  : "bg-zinc-800 text-zinc-100 hover:bg-zinc-700"
              }`}
            >
              Spin
            </button>
          </div>
          <button
            type="button"
            onClick={fitView}
            disabled={points.length === 0}
            className="absolute right-3 top-3 rounded-md bg-zinc-800 px-3 py-1.5 text-sm text-zinc-100 hover:bg-zinc-700 disabled:opacity-40"
          >
            Fit view
          </button>
        </>
      )}
    </div>
  );
}
