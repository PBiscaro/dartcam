// Mode démo (?demo dans l'URL) : une fausse caméra filme une cible simulée en 3D,
// pour tester l'app sans vraie cible ni téléphone.
import { Scene } from './scene.js?v=4';

export function startDemo(video) {
  const scene = new Scene({ W: 960, H: 540, side: 35, up: -10, fill: 0.95, noise: 2, shadow: 0.25, seed: Date.now() });
  const timer = setInterval(() => scene.frame(), 60);
  video.srcObject = scene.canvas.captureStream(20);
  const gauss = () => (Math.random() + Math.random() + Math.random() - 1.5) * 0.9;
  return {
    throwAt: (x, y) => scene.throwAt(x, y),
    clear: () => scene.clear(),
    throwRandom() {
      if (scene.darts.length >= 3) return scene.clear(); // 4e appui : on retire les fléchettes
      scene.throwAt(gauss() * 40, -103 + gauss() * 40); // vise le T20
    },
    calibPoints: () => scene.calibPoints(),
    stop: () => clearInterval(timer),
    scene,
  };
}
