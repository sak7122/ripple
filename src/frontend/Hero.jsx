import React, { useEffect, useRef } from 'react';
import { Frame } from '@forge/react';
import { events } from '@forge/bridge';
import { heroHeight, heroOf } from '../core/view.js';

/**
 * The drop-on-a-lake animation at the top of the Ripple page. It is a static
 * page in a frame, so it is told what to draw over events. It says when it is
 * listening, because an event sent before that is lost.
 */
export function Hero({ changes }) {
  const scene = useRef(null);
  scene.current = changes ? heroOf(changes) : null;

  useEffect(() => {
    let subscription;
    let gone = false;
    events
      .on('ripple-hero-ready', () => {
        if (scene.current) events.emit('ripple-hero-scene', scene.current);
      })
      .then((s) => (gone ? s.unsubscribe() : (subscription = s)));
    return () => {
      gone = true;
      subscription?.unsubscribe();
    };
  }, []);

  const signature = JSON.stringify(scene.current);
  useEffect(() => {
    if (scene.current) events.emit('ripple-hero-scene', scene.current);
  }, [signature]);

  return <Frame resource="hero" height={`${heroHeight(globalThis.screen?.availHeight)}px`} />;
}
