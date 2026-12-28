import * as THREE from 'three';
import { COLORS, SUN_DIRECTION } from '../constants';
import type { QualitySpec } from '../types';
import type { ProceduralTexturePack } from './textures';

const _sunVec = new THREE.Vector3(SUN_DIRECTION.x, SUN_DIRECTION.y, SUN_DIRECTION.z).normalize();

export class SkyAtmosphereSystem {
  public readonly group = new THREE.Group();
  public readonly sunLight: THREE.DirectionalLight;
  public readonly hemiLight: THREE.HemisphereLight;
  public readonly rimLight: THREE.DirectionalLight;
  public readonly skyMesh: THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial>;
  public readonly godRayGroup = new THREE.Group();
  private pollenPoints: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>;
  private pollenBasePos: Float32Array;
  private maxParticles = 340;
  private fog: THREE.FogExp2;
  private envRT: THREE.WebGLRenderTarget | null = null;
  private sunOffset = _sunVec.clone().multiplyScalar(85);
  private rayMeshes: THREE.Mesh[] = [];
  private rayMat: THREE.MeshBasicMaterial;
  private time = 0;

  constructor(
    private readonly scene: THREE.Scene,
    textures: ProceduralTexturePack,
    isSoftwareGl: boolean
  ) {
    this.group.name = 'SkyAtmosphereSystem';

    // Horizon-matched atmospheric golden-hour fog
    this.fog = new THREE.FogExp2(COLORS.fogGolden, 0.0038);
    this.scene.fog = this.fog;
    this.scene.background = new THREE.Color(COLORS.skyHorizon);

    // Custom GLSL procedural golden-hour sky dome with clouds & Mie sun scattering
    const skyGeo = new THREE.SphereGeometry(520, 32, 20);
    const skyMat = new THREE.ShaderMaterial({
      name: 'GoldenHourSkyMaterial',
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {
        uTime: { value: 0 },
        uSunDir: { value: _sunVec.clone() },
        uZenithColor: { value: new THREE.Color(COLORS.skyZenith) },
        uMidColor: { value: new THREE.Color(COLORS.skyMid) },
        uHorizonColor: { value: new THREE.Color(COLORS.skyHorizon) },
        uSunColor: { value: new THREE.Color(COLORS.sunGlow) },
      },
      vertexShader: /* glsl */ `
        varying vec3 vWorldDir;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldDir = normalize(position);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform vec3 uSunDir;
        uniform vec3 uZenithColor;
        uniform vec3 uMidColor;
        uniform vec3 uHorizonColor;
        uniform vec3 uSunColor;
        varying vec3 vWorldDir;

        float hash21(vec2 p) {
          p = fract(p * vec2(123.34, 456.21));
          p += dot(p, p + 45.32);
          return fract(p.x * p.y);
        }

        float noise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          float a = hash21(i);
          float b = hash21(i + vec2(1.0, 0.0));
          float c = hash21(i + vec2(0.0, 1.0));
          float d = hash21(i + vec2(1.0, 1.0));
          return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
        }

        float fbm(vec2 p) {
          float v = 0.0;
          float amp = 0.5;
          mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
          for (int i = 0; i < 4; i++) {
            v += amp * noise(p);
            p = rot * p * 2.03;
            amp *= 0.5;
          }
          return v;
        }

        void main() {
          vec3 dir = normalize(vWorldDir);
          float h = clamp(dir.y, -0.15, 1.0);

          // Multi-stop vertical gradient
          float t1 = smoothstep(0.0, 0.28, max(0.0, h));
          float t2 = smoothstep(0.22, 0.92, max(0.0, h));
          vec3 col = mix(uHorizonColor, uMidColor, t1);
          col = mix(col, uZenithColor, t2);

          // Subtle warm glow near horizon band facing sun
          float sunDot = max(0.0, dot(dir, normalize(uSunDir)));
          float horizonBand = exp(-abs(dir.y) * 5.2);
          col += vec3(0.42, 0.22, 0.06) * horizonBand * (0.35 + 0.65 * pow(sunDot, 2.2));

          // Mie scattering halo + crisp solar disc
          float mieHalo = pow(sunDot, 12.0) * 0.42 + pow(sunDot, 72.0) * 0.72;
          float sunDisc = smoothstep(0.9985, 0.9994, sunDot) * 2.2;
          col += uSunColor * (mieHalo + sunDisc);

          // Drifting sunlit cumulus clouds above horizon
          if (dir.y > 0.02) {
            vec2 cloudUv = dir.xz / (dir.y + 0.22) * 1.45;
            cloudUv += vec2(uTime * 0.0085, uTime * 0.0038);
            float c1 = fbm(cloudUv);
            float c2 = fbm(cloudUv * 2.1 - vec2(uTime * 0.005, 0.0));
            float cloudDensity = smoothstep(0.47, 0.80, c1 * 0.72 + c2 * 0.36);
            cloudDensity *= smoothstep(0.02, 0.16, dir.y);
            vec3 cloudShade = mix(vec3(0.56, 0.56, 0.62), vec3(1.0, 0.91, 0.76), smoothstep(0.25, 0.85, c1 + sunDot * 0.35));
            col = mix(col, cloudShade + uSunColor * pow(sunDot, 5.0) * 0.28, cloudDensity * 0.62);
          }

          // Slightly darken below horizon line
          if (dir.y < 0.0) {
            col = mix(col, vec3(0.28, 0.27, 0.21), smoothstep(0.0, -0.18, dir.y));
          }

          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    this.skyMesh = new THREE.Mesh(skyGeo, skyMat);
    this.skyMesh.name = 'SkyDome';
    this.skyMesh.frustumCulled = false;
    this.group.add(this.skyMesh);

    // 3-point outdoor golden-hour lighting rig
    this.hemiLight = new THREE.HemisphereLight(COLORS.hemiSky, COLORS.hemiGround, 1.35);
    this.group.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(COLORS.sunKey, 2.85);
    this.sunLight.position.copy(this.sunOffset);
    this.sunLight.castShadow = !isSoftwareGl;
    this.sunLight.shadow.mapSize.set(isSoftwareGl ? 512 : 2048, isSoftwareGl ? 512 : 2048);
    this.sunLight.shadow.camera.near = 15;
    this.sunLight.shadow.camera.far = 210;
    const d = 56;
    this.sunLight.shadow.camera.left = -d;
    this.sunLight.shadow.camera.right = d;
    this.sunLight.shadow.camera.top = d;
    this.sunLight.shadow.camera.bottom = -d;
    this.sunLight.shadow.bias = -0.0005;
    this.sunLight.shadow.normalBias = 0.06;
    this.group.add(this.sunLight);
    this.group.add(this.sunLight.target);

    // Cool sky rim/backlight separating T-Rex silhouette from forest canopy
    this.rimLight = new THREE.DirectionalLight(COLORS.rimLight, 0.72);
    this.rimLight.position.set(-_sunVec.x * 60, 28, -_sunVec.z * 60);
    this.rimLight.castShadow = false;
    this.group.add(this.rimLight);

    // Volumetric-style sunlit god-ray shafts filtering diagonally through pines
    this.godRayGroup.name = 'SunShafts';
    this.rayMat = new THREE.MeshBasicMaterial({
      map: textures.godRayTexture,
      color: 0xffe2a6,
      transparent: true,
      opacity: 0.095,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      fog: true,
    });

    const rayGeo = new THREE.PlaneGeometry(14, 74);
    const rayOffsets = [
      [-26, 22, -18],
      [-8, 25, -44],
      [18, 24, -36],
      [34, 22, -10],
      [-42, 23, 22],
      [14, 26, 30],
      [-16, 24, 48],
      [48, 22, -48],
      [-64, 26, -24],
      [2, 24, -76],
    ];
    for (let i = 0; i < rayOffsets.length; i++) {
      const [rx, ry, rz] = rayOffsets[i];
      const mesh = new THREE.Mesh(rayGeo, this.rayMat);
      mesh.position.set(rx, ry, rz);
      mesh.scale.set(0.85 + (i % 3) * 0.28, 0.9 + (i % 2) * 0.22, 1);
      // Tilt plane to match sun vector angle
      mesh.rotation.set(0.32, Math.atan2(_sunVec.x, _sunVec.z) + (i % 2) * 0.14, 0.72);
      mesh.renderOrder = 3;
      this.rayMeshes.push(mesh);
      this.godRayGroup.add(mesh);
    }
    this.group.add(this.godRayGroup);

    // Drifting golden dust motes / forest pollen floating around the player
    const pGeo = new THREE.BufferGeometry();
    const positions = new Float32Array(this.maxParticles * 3);
    this.pollenBasePos = new Float32Array(this.maxParticles * 3);
    for (let i = 0; i < this.maxParticles; i++) {
      const x = (Math.random() - 0.5) * 90;
      const y = 0.8 + Math.random() * 19;
      const z = (Math.random() - 0.5) * 90;
      positions[i * 3] = x;
      positions[i * 3 + 1] = y;
      positions[i * 3 + 2] = z;
      this.pollenBasePos[i * 3] = x;
      this.pollenBasePos[i * 3 + 1] = y;
      this.pollenBasePos[i * 3 + 2] = z;
    }
    pGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const pMat = new THREE.PointsMaterial({
      map: textures.pollenSprite,
      color: 0xffe4aa,
      size: 0.42,
      transparent: true,
      opacity: 0.62,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      sizeAttenuation: true,
    });
    this.pollenPoints = new THREE.Points(pGeo, pMat);
    this.pollenPoints.name = 'GoldenPollen';
    this.pollenPoints.frustumCulled = false;
    this.group.add(this.pollenPoints);

    this.scene.add(this.group);
  }

  /** Bakes golden-hour sky environment map via PMREMGenerator for realistic PBR reflections */
  bakeEnvironment(renderer: THREE.WebGLRenderer) {
    try {
      const pmrem = new THREE.PMREMGenerator(renderer);
      pmrem.compileEquirectangularShader();
      const envScene = new THREE.Scene();
      const envSky = new THREE.Mesh(
        new THREE.SphereGeometry(20, 24, 14),
        this.skyMesh.material.clone()
      );
      envScene.add(envSky);

      // Add warm forest floor hemisphere bounce inside env probe
      const bounce = new THREE.Mesh(
        new THREE.CircleGeometry(18, 24),
        new THREE.MeshBasicMaterial({ color: 0x3b3e26, side: THREE.DoubleSide })
      );
      bounce.rotation.x = -Math.PI / 2;
      bounce.position.y = -4;
      envScene.add(bounce);

      if (this.envRT) this.envRT.dispose();
      this.envRT = pmrem.fromScene(envScene, 0.04);
      this.scene.environment = this.envRT.texture;
      this.scene.environmentIntensity = 0.85;

      envSky.geometry.dispose();
      (envSky.material as THREE.Material).dispose();
      bounce.geometry.dispose();
      (bounce.material as THREE.Material).dispose();
      pmrem.dispose();
    } catch {
      // Fallback: leave lighting rig active without crashing
    }
  }

  applyQuality(spec: QualitySpec, shadowsAllowed: boolean, isSoftwareGl: boolean) {
    this.fog.density = spec.fogDensity;
    this.godRayGroup.visible = spec.godRays;
    this.pollenPoints.geometry.setDrawRange(0, Math.min(this.maxParticles, spec.particleCount));

    const wantShadow = spec.shadowsEnabled && shadowsAllowed && !isSoftwareGl;
    this.sunLight.castShadow = wantShadow;
    if (wantShadow) {
      if (this.sunLight.shadow.mapSize.x !== spec.shadowMapSize) {
        this.sunLight.shadow.mapSize.set(spec.shadowMapSize, spec.shadowMapSize);
        this.sunLight.shadow.map?.dispose();
        this.sunLight.shadow.map = null;
      }
    }
  }

  update(dt: number, focusPos: THREE.Vector3) {
    this.time += dt;
    this.skyMesh.material.uniforms.uTime.value = this.time;
    this.skyMesh.position.copy(focusPos);

    // Move tight shadow frustum smoothly with player (snapped to texel grid to prevent shimmer)
    const snap = 1.0;
    const tx = Math.round(focusPos.x / snap) * snap;
    const tz = Math.round(focusPos.z / snap) * snap;
    this.sunLight.target.position.set(tx, focusPos.y, tz);
    this.sunLight.position.set(
      tx + this.sunOffset.x,
      focusPos.y + this.sunOffset.y,
      tz + this.sunOffset.z
    );
    this.rimLight.position.set(
      tx - _sunVec.x * 55,
      focusPos.y + 26,
      tz - _sunVec.z * 55
    );

    // Subtle shimmer on god rays
    if (this.godRayGroup.visible) {
      this.rayMat.opacity = 0.08 + Math.sin(this.time * 0.45) * 0.018;
    }

    // Wrap golden pollen motes seamlessly around player position
    const posAttr = this.pollenPoints.geometry.attributes.position as THREE.BufferAttribute;
    const arr = posAttr.array as Float32Array;
    const count = this.pollenPoints.geometry.drawRange.count || this.maxParticles;
    const span = 90;
    const half = span * 0.5;
    for (let i = 0; i < count; i++) {
      const i3 = i * 3;
      const bx = this.pollenBasePos[i3] + Math.sin(this.time * 0.35 + i) * 1.4 + this.time * 0.55;
      const by = this.pollenBasePos[i3 + 1] + Math.sin(this.time * 0.65 + i * 0.7) * 0.6;
      const bz = this.pollenBasePos[i3 + 2] + Math.cos(this.time * 0.28 + i * 1.3) * 1.2 + this.time * 0.25;
      arr[i3] = focusPos.x + ((((bx - focusPos.x) % span) + span + half) % span) - half;
      arr[i3 + 1] = focusPos.y - 2 + ((((by) % 18) + 18) % 18);
      arr[i3 + 2] = focusPos.z + ((((bz - focusPos.z) % span) + span + half) % span) - half;
    }
    posAttr.needsUpdate = true;
  }

  dispose() {
    this.skyMesh.geometry.dispose();
    this.skyMesh.material.dispose();
    this.rayMat.dispose();
    if (this.rayMeshes[0]) this.rayMeshes[0].geometry.dispose();
    this.pollenPoints.geometry.dispose();
    this.pollenPoints.material.dispose();
    this.envRT?.dispose();
    this.scene.remove(this.group);
  }
}
