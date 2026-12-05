// Estrellas de la capa de fondo que llegan en bloques (las de Gaia DR4 hasta 200 pc que no estaban; bloquesCapa.js):
// se piden los bloques que hacen falta según dónde está la cámara y el modo de brillo, y se dibujan con el mismo
// material que la capa de CieloUnido (StarField.jsx), así que se ven igual que el resto de la capa.
import { useEffect, useRef, useState } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { BLOQUES_URL, MANIFIESTO, MANIFIESTO_VERSION, cargarBloque, planCarga, urgenciaBloque } from './bloquesCapa.js';
import { geometriaSoltada } from './geometriaGpu.js';
import { parametrosBrillo } from './modosBrillo.js';
import { useEsComputador } from '../esComputador.js';

// Pedidos a la vez, distancia (pc) que debe moverse la cámara para volver a revisar y espera antes de volver a pedir un
// bloque que falló.
const EN_CAMINO_MAX = 2, MOVIDA_PC = 0.5, REINTENTO_MS = 30000;
// Estrellas de bloques cargadas a la vez: sin tope en computador; en pantallas chicas, las de los bloques más cercanos.
const PRESUPUESTO_CELULAR = 300000;

function puntosDeBloque(bloque, datos, material) {
  const geometria = geometriaSoltada({
    position: new THREE.BufferAttribute(datos.posiciones, 3),
    magnitud: new THREE.BufferAttribute(datos.magnitudes, 1),
    // El dibujo solo lee el primer componente del tinte en la capa (el byte de color); los otros quedan en cero.
    tinte: new THREE.BufferAttribute(datos.colores, 1, true),
    clase: new THREE.BufferAttribute(new Uint8Array(datos.n), 1),
  });
  // Las posiciones van respecto de la esquina del bloque: la esfera envolvente es la de su caja, así que un bloque
  // que no está en pantalla no se dibuja.
  const [dx, dy, dz] = bloque.tam;
  geometria.boundingSphere = new THREE.Sphere(new THREE.Vector3(dx / 2, dy / 2, dz / 2), Math.hypot(dx, dy, dz) / 2);
  return new THREE.Points(geometria, material);
}

// Un bloque cargado que ya no hace falta queda en memoria pero no se dibuja: desde la cámara ninguna de sus estrellas
// pasaría el corte del dibujo, así que la imagen no cambia y la GPU no las recorre.
function mostrarNecesarios(cargados, bloques, camara, modo) {
  for (const [k, puntos] of cargados) puntos.visible = urgenciaBloque(bloques[k], camara, modo) < Infinity;
}

// `materialRef`: el material del cielo unido (StarField.jsx), que se lee al llegar cada bloque.
export default function CapaEnBloques({ materialRef, origin }) {
  const invalidate = useThree(state => state.invalidate);
  const presupuesto = useEsComputador() ? Infinity : PRESUPUESTO_CELULAR;
  const [manifiesto, setManifiesto] = useState(null);
  const grupo = useRef();
  // cargados: índice → Points; enCamino: índice → AbortController; revisada: cámara y modo de la última revisión;
  // origen: el de la escena, para ubicar los bloques que llegan.
  const estado = useRef({ cargados: new Map(), enCamino: new Map(), fallidos: new Set(), revisada: null, origen: origin });

  useEffect(() => {
    const control = new AbortController();
    fetch(BLOQUES_URL + MANIFIESTO, { signal: control.signal })
      .then(respuesta => (respuesta.ok ? respuesta.json() : null))
      .then(m => {
        if (m?.version === MANIFIESTO_VERSION) { setManifiesto(m); invalidate(); }
        else if (m) console.warn(`Capa en bloques: versión ${m.version} del manifiesto; se esperaba ${MANIFIESTO_VERSION}`);
      })
      .catch(error => { if (error.name !== 'AbortError') console.warn('Capa en bloques no disponible:', error.message); });
    return () => control.abort();
  }, [invalidate]);

  // Al cambiar el origen de la escena, cada bloque se mueve con él (las posiciones van respecto de su esquina).
  useEffect(() => {
    const e = estado.current;
    e.origen = origin;
    e.revisada = null;
    if (!manifiesto) return;
    for (const [k, puntos] of e.cargados) {
      const o = manifiesto.bloques[k].o;
      puntos.position.set(o[0] - origin[0], o[1] - origin[1], o[2] - origin[2]);
    }
  }, [manifiesto, origin]);

  // Con otro presupuesto (la ventana pasó de computador a celular o al revés) se vuelve a revisar.
  useEffect(() => { estado.current.revisada = null; invalidate(); }, [presupuesto, invalidate]);

  // Al desmontar: cortar los pedidos en camino y soltar la memoria de la GPU.
  useEffect(() => {
    const e = estado.current;
    return () => {
      for (const control of e.enCamino.values()) control.abort();
      for (const puntos of e.cargados.values()) puntos.geometry.dispose();
      e.enCamino.clear();
      e.cargados.clear();
    };
  }, []);

  useFrame(({ camera }) => {
    if (!manifiesto || !grupo.current || !materialRef.current) return;
    const e = estado.current;
    const camara = [camera.position.x + origin[0], camera.position.y + origin[1], camera.position.z + origin[2]];
    const modo = parametrosBrillo();
    const r = e.revisada;
    if (r && r.fisico === modo.fisico && r.limite === modo.limite
      && Math.hypot(camara[0] - r.camara[0], camara[1] - r.camara[1], camara[2] - r.camara[2]) < MOVIDA_PC) return;
    e.revisada = { camara, ...modo };
    const { bloques } = manifiesto;
    const { pedir, soltar } = planCarga(bloques, camara, modo,
      { cargados: e.cargados, enCamino: e.enCamino, fallidos: e.fallidos, libres: EN_CAMINO_MAX - e.enCamino.size, presupuesto });
    for (const k of soltar) {
      const puntos = e.cargados.get(k);
      grupo.current.remove(puntos);
      puntos.geometry.dispose();
      e.cargados.delete(k);
    }
    mostrarNecesarios(e.cargados, bloques, camara, modo);
    for (const k of pedir) {
      const control = new AbortController();
      e.enCamino.set(k, control);
      cargarBloque(bloques[k], { signal: control.signal })
        .then(datos => {
          if (control.signal.aborted || !grupo.current || !materialRef.current) return;
          const puntos = puntosDeBloque(bloques[k], datos, materialRef.current);
          const o = bloques[k].o, origen = e.origen;
          puntos.position.set(o[0] - origen[0], o[1] - origen[1], o[2] - origen[2]);
          e.cargados.set(k, puntos);
          grupo.current.add(puntos);
        })
        .catch(error => {
          if (control.signal.aborted) return;
          console.warn(`Capa en bloques: ${bloques[k].archivo}:`, error.message);
          e.fallidos.add(k);
          setTimeout(() => { e.fallidos.delete(k); e.revisada = null; invalidate(); }, REINTENTO_MS);
        })
        .finally(() => {
          if (e.enCamino.get(k) !== control) return;
          e.enCamino.delete(k);
          // Con un pedido menos en camino (o un bloque nuevo) se vuelve a revisar y se dibuja.
          e.revisada = null;
          invalidate();
        });
    }
  });

  return <group ref={grupo} />;
}
