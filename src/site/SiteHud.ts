import type * as THREE from 'three';
import type { VehicleTelemetry } from '../vehicles/Vehicle';
import type { SiteTerrain } from './SiteTerrain';

const CSS = `
.sh-panel{position:absolute;font:13px/1.45 system-ui,"Noto Sans Bengali",sans-serif;color:#eef3f5;background:rgba(12,20,26,.72);border-radius:10px;padding:8px 12px;pointer-events:none;backdrop-filter:blur(4px)}
.sh-info{left:12px;top:12px;min-width:230px}
.sh-info b{color:#8fd3ff;font-weight:600}
.sh-help{left:12px;bottom:12px;max-width:560px}
.sh-help kbd{display:inline-block;min-width:16px;padding:0 5px;margin-right:4px;border-radius:4px;background:#2b3a44;border:1px solid #47606e;font:12px monospace;text-align:center}
.sh-map{right:12px;top:12px;padding:6px;pointer-events:auto}
.sh-map canvas{display:block;border-radius:6px}
.sh-toast{left:50%;top:18%;transform:translateX(-50%);font-size:15px;opacity:0;transition:opacity .3s}
.sh-prompt{left:50%;bottom:22%;transform:translateX(-50%);font-size:15px}
.sh-cross{position:absolute;left:50%;top:50%;width:6px;height:6px;margin:-3px;border-radius:50%;background:rgba(255,255,255,.75);pointer-events:none}
`;

/** Small on-screen panels: where you are (real UTM coordinates), keys, a mini map of the satellite image. */
export class SiteHud {
  private info: HTMLDivElement;
  private help: HTMLDivElement;
  private mapBox: HTMLDivElement;
  private map: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private img = new Image();
  private toastEl: HTMLDivElement;
  private prompt: HTMLDivElement;
  private toastTimer = 0;
  private frame = 0;

  constructor(parent: HTMLElement, private terrain: SiteTerrain, base: string) {
    const st = document.createElement('style');
    st.textContent = CSS;
    document.head.appendChild(st);
    const div = (cls: string): HTMLDivElement => {
      const d = document.createElement('div');
      d.className = 'sh-panel ' + cls;
      parent.appendChild(d);
      return d;
    };
    this.info = div('sh-info');
    this.help = div('sh-help');
    this.help.innerHTML = [
      '<b>Afilgate WTP site</b> · click the view to look with the mouse',
      '<kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> walk / drive · <kbd>Shift</kbd> run · <kbd>Space</kbd> jump / swim up / handbrake',
      '<kbd>P</kbd> eye view (walking or driver seat) · <kbd>V</kbd> free camera (<kbd>Q</kbd>/<kbd>E</kbd> down/up, wheel = speed, <kbd>T</kbd> = put the player here)',
      '<kbd>F</kbd> get in / out of the Jeep · <kbd>R</kbd> reset Jeep · <kbd>C</kbd> dive · <kbd>M</kbd> map · <kbd>\\</kbd> day / day-night · <kbd>H</kbd> hide this',
    ].join('<br>');
    this.mapBox = div('sh-map');
    this.map = document.createElement('canvas');
    const w = Math.min(300, Math.round(window.innerWidth * 0.28));
    this.map.width = w;
    this.map.height = Math.round((w * (terrain.z1 - terrain.z0)) / (terrain.x1 - terrain.x0));
    this.mapBox.appendChild(this.map);
    this.ctx = this.map.getContext('2d')!;
    this.img.src = base + 'sat_map.jpg';
    this.toastEl = div('sh-toast');
    this.prompt = div('sh-prompt');
    this.prompt.style.display = 'none';
    this.prompt.textContent = 'Press F to drive the Jeep';
    const cross = document.createElement('div');
    cross.className = 'sh-cross';
    parent.appendChild(cross);
  }

  toggleHelp(): void {
    this.help.style.display = this.help.style.display === 'none' ? '' : 'none';
  }

  toggleMap(): void {
    this.mapBox.style.display = this.mapBox.style.display === 'none' ? '' : 'none';
  }

  toast(text: string, ms = 3500): void {
    this.toastEl.textContent = text;
    this.toastEl.style.opacity = '1';
    clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => (this.toastEl.style.opacity = '0'), ms);
  }

  update(focus: THREE.Vector3, yaw: number, mode: string, tel: VehicleTelemetry | null, jeep: THREE.Vector3, nearJeep: boolean): void {
    this.prompt.style.display = nearJeep ? '' : 'none';
    if (this.frame++ % 6 !== 0) return;
    const t = this.terrain;
    const u = t.localToUtm(focus.x, focus.z);
    const ground = t.heightAt(focus.x, focus.z);
    let html = `<b>${mode}</b><br>UTM 45N &nbsp;E ${u.E.toFixed(1)} &nbsp;N ${u.N.toFixed(1)}<br>Ground ${ground.toFixed(1)} m · eye ${focus.y.toFixed(1)} m`;
    if (t.riverAt(focus.x, focus.z) > 0.5) html += `<br>Bhairab: depth ${(t.water - ground).toFixed(1)} m (water ${t.water.toFixed(1)} m)`;
    if (tel) html += `<br>${Math.abs(tel.kmh).toFixed(0)} km/h · gear ${tel.gear === -1 ? 'R' : tel.gear === 0 ? 'N' : tel.gear}${tel.auto ? ' (auto)' : ''}`;
    this.info.innerHTML = html;

    // mini map
    const c = this.ctx;
    const W = this.map.width;
    const H = this.map.height;
    const px = (x: number) => ((x - t.x0) / (t.x1 - t.x0)) * W;
    const pz = (z: number) => ((z - t.z0) / (t.z1 - t.z0)) * H;
    if (this.img.complete && this.img.naturalWidth) c.drawImage(this.img, 0, 0, W, H);
    else {
      c.fillStyle = '#244';
      c.fillRect(0, 0, W, H);
    }
    c.font = '13px sans-serif';
    c.fillText('🚙', px(jeep.x) - 8, pz(jeep.z) + 5);
    const x = px(focus.x);
    const z = pz(focus.z);
    const fx = -Math.sin(yaw);
    const fz = -Math.cos(yaw);
    c.fillStyle = '#ffdd33';
    c.strokeStyle = '#000';
    c.beginPath();
    c.moveTo(x + fx * 9, z + fz * 9);
    c.lineTo(x - fx * 5 + fz * 5, z - fz * 5 - fx * 5);
    c.lineTo(x - fx * 5 - fz * 5, z - fz * 5 + fx * 5);
    c.closePath();
    c.fill();
    c.stroke();
  }
}
