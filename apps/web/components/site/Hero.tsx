'use client';
import { useEffect, useRef } from 'react';
import { LogoMark, BRAND } from './Logo';
import { Split } from './Split';
import { useSignedIn } from './use-signed-in';

const Marquee = ({
  items,
  cls = '',
  link = false,
}: {
  items: string[];
  cls?: string;
  link?: boolean;
}) => (
  <div className={'mq ' + cls} data-copies="2">
    <div className="mq-track">
      {[0, 1].map((c) =>
        items.map((w) =>
          link ? (
            <a
              key={String(c) + w}
              href="/#compare"
              aria-hidden={c ? 'true' : undefined}
              tabIndex={c ? -1 : undefined}
            >
              {w}
            </a>
          ) : (
            <span key={String(c) + w} aria-hidden={c ? 'true' : undefined}>
              {w}
            </span>
          ),
        ),
      )}
    </div>
  </div>
);
export { Marquee };

/** Hero background: a constellation of agents with message packets that reacts to the pointer. */
function AgentField({ host }: { host: React.RefObject<HTMLElement | null> }) {
  const cv = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const hero = host.current,
      c = cv.current;
    if (!hero || !c || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const ctx = c.getContext('2d');
    // Null when the canvas already has a context of another type, or when the
    // browser refuses one. The decoration simply does not run.
    if (ctx === null) return;
    let W = 0,
      H = 0,
      mx = -999,
      my = -999,
      vis = true,
      last = 0,
      spawn = 0,
      raf = 0;
    interface P {
      x: number;
      y: number;
      vx: number;
      vy: number;
      c: string;
      r: number;
    }
    interface Pk {
      a: P;
      b: P;
      t: number;
      c: string;
    }
    let pts: P[] = [];
    const pks: Pk[] = [];
    // Agents in the workspace's indigo and its neutral grey. No green: green is kept for
    // what code verified, and the field is the part that only proposes.
    const COLS = ['143,136,255', '143,136,255', '107,107,115', '81,69,216'] as const;
    // Indexing by a computed number is `| undefined` under noUncheckedIndexedAccess.
    // COLS is a tuple, so element 0 is known to exist and closes the gap honestly.
    const colour = (i: number): string => COLS[i % COLS.length] ?? COLS[0];
    const LINK = 130;
    const size = () => {
      const r = hero.getBoundingClientRect(),
        dpr = Math.min(2, devicePixelRatio || 1);
      W = r.width;
      H = r.height;
      c.width = W * dpr;
      c.height = H * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const n = Math.round(Math.max(14, Math.min(48, W / 28)));
      pts = Array.from({ length: n }, (_, i) => ({
        x: Math.random() * W,
        y: Math.random() * H * 0.85,
        vx: (Math.random() - 0.5) * 0.28,
        vy: (Math.random() - 0.5) * 0.28,
        c: colour(i),
        r: 1.6 + Math.random() * 2.2,
      }));
    };
    size();
    const onMove = (e: PointerEvent) => {
      const r = hero.getBoundingClientRect();
      mx = e.clientX - r.left;
      my = e.clientY - r.top;
    };
    const onLeave = () => {
      mx = my = -999;
    };
    addEventListener('resize', size);
    hero.addEventListener('pointermove', onMove, { passive: true });
    hero.addEventListener('pointerleave', onLeave);
    const io = new IntersectionObserver((es) => {
      vis = es[0]?.isIntersecting ?? false;
    });
    io.observe(hero);
    const frame = (t: number) => {
      raf = requestAnimationFrame(frame);
      if (!vis || document.hidden) return;
      const dt = Math.min(40, t - last || 16);
      last = t;
      const k = dt / 16;
      ctx.clearRect(0, 0, W, H);
      for (const p of pts) {
        p.x += p.vx * k;
        p.y += p.vy * k;
        if (p.x < -10) p.x = W + 10;
        if (p.x > W + 10) p.x = -10;
        if (p.y < -10) p.y = H * 0.85;
        if (p.y > H * 0.85 + 10) p.y = -10;
        const dx = mx - p.x,
          dy = my - p.y,
          d2 = dx * dx + dy * dy;
        if (d2 < 22000) {
          const f = (1 - d2 / 22000) * 0.02 * k;
          p.x += dx * f;
          p.y += dy * f;
        }
      }
      ctx.lineWidth = 1;
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i];
        if (p === undefined) continue;
        for (let j = i + 1; j < pts.length; j++) {
          const q = pts[j];
          if (q === undefined) continue;
          const ax = p.x - q.x,
            ay = p.y - q.y,
            d = ax * ax + ay * ay;
          if (d < LINK * LINK) {
            ctx.strokeStyle = `rgba(${p.c},${(0.22 * (1 - Math.sqrt(d) / LINK)).toFixed(3)})`;
            ctx.beginPath();
            ctx.moveTo(p.x, p.y);
            ctx.lineTo(q.x, q.y);
            ctx.stroke();
          }
        }
        const cx = mx - p.x,
          cy = my - p.y,
          cd = Math.sqrt(cx * cx + cy * cy);
        if (cd < 170) {
          ctx.strokeStyle = `rgba(81,69,216,${(0.4 * (1 - cd / 170)).toFixed(3)})`;
          ctx.beginPath();
          ctx.moveTo(p.x, p.y);
          ctx.lineTo(mx, my);
          ctx.stroke();
        }
      }
      for (const p of pts) {
        ctx.fillStyle = `rgba(${p.c},.7)`;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, 6.2832);
        ctx.fill();
      }
      spawn -= dt;
      if (spawn <= 0 && pks.length < 7) {
        spawn = 260 + Math.random() * 380;
        for (let tries = 0; tries < 12; tries++) {
          const a = pts[(Math.random() * pts.length) | 0],
            b = pts[(Math.random() * pts.length) | 0];
          if (a === undefined || b === undefined || a === b) continue;
          const ex = a.x - b.x,
            ey = a.y - b.y;
          if (ex * ex + ey * ey < LINK * LINK) {
            pks.push({ a, b, t: 0, c: a.c });
            break;
          }
        }
      }
      for (let i = pks.length - 1; i >= 0; i--) {
        const pk = pks[i];
        if (pk === undefined) continue;
        pk.t += dt / 700;
        if (pk.t >= 1) {
          pks.splice(i, 1);
          continue;
        }
        const x = pk.a.x + (pk.b.x - pk.a.x) * pk.t,
          y = pk.a.y + (pk.b.y - pk.a.y) * pk.t;
        ctx.fillStyle = `rgba(${pk.c},.28)`;
        ctx.beginPath();
        ctx.arc(x, y, 7, 0, 6.2832);
        ctx.fill();
        ctx.fillStyle = 'rgba(255,255,255,.95)';
        ctx.beginPath();
        ctx.arc(x, y, 2.6, 0, 6.2832);
        ctx.fill();
      }
    };
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      removeEventListener('resize', size);
      hero.removeEventListener('pointermove', onMove);
      hero.removeEventListener('pointerleave', onLeave);
      io.disconnect();
    };
  }, [host]);
  return <canvas id="agent-field" ref={cv} aria-hidden="true" />;
}

/**
 * The verdict shapes the workspace draws: a tick and a cross on a filled disc. The shape
 * carries the meaning and the colour only reinforces it, as in the product.
 */
function Glyph({ verdict }: { verdict: 'pass' | 'fail' }) {
  return (
    <svg
      className={`vg vg--${verdict}`}
      viewBox="0 0 16 16"
      width="16"
      height="16"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="8" cy="8" r="7.25" fill="currentColor" />
      <path
        d={verdict === 'pass' ? 'M4.9 8.3l2.1 2.1 4.1-4.5' : 'M5.6 5.6l4.8 4.8M10.4 5.6l-4.8 4.8'}
        fill="none"
        stroke="#fff"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * The hero's picture: one run of the test gate, refusing.
 *
 * It used to be a generic dashboard (a welcome line, four tiles, a table of specs), which
 * is what every AI tool's hero shows and says nothing about this one. What this product
 * has that others do not is the moment on screen here: an agent says a task is done and
 * deterministic code says it is not. The sentences are the ones the workspace's gate
 * record actually renders for these verdicts (`components/workspace/gate-model.ts`), so
 * the picture shows the product rather than an idea of it. The identifiers are examples.
 *
 * A figure with real text rather than an image: it reads with CSS off, it translates,
 * and a screen reader gets the same story in order. Nothing in it is a link, because
 * nothing in it does anything.
 */
function GateRecord() {
  return (
    <figure className="win hs-win gm" aria-labelledby="gm-cap">
      <div className="win-bar">
        <i className="dot" />
        <i className="dot" />
        <i className="dot" />
        <span className="gm-path">
          <LogoMark size={14} /> Gate record
        </span>
      </div>

      <div className="gm-body">
        <p className="gm-claim">
          <span className="gm-who">Claude Code</span>
          <span className="gm-said">
            <code>complete_task</code> TASK-002 · “Done. Tests added and passing.”
          </span>
        </p>

        <article className="gm-task">
          <header className="gm-task-head">
            <code className="gm-key">TASK-002</code>
            <b className="gm-title">Deduct TDS at the Section 393 rate</b>
            <span className="gm-badge">Refused</span>
          </header>

          <ul className="gm-checks">
            <li className="gm-check ok">
              <Glyph verdict="pass" />
              <span className="gm-label">Tests at the commit</span>
              <span className="gm-line">
                Tests passed at <code>4e1c09a2b7f3</code>
              </span>
              <span className="gm-ev">
                <code>npm test</code> · exit 0
              </span>
            </li>
            <li className="gm-check bad">
              <Glyph verdict="fail" />
              <span className="gm-label">Fail-before proof</span>
              <span className="gm-line">
                The named tests did not fail before the change, so they prove nothing
              </span>
              <span className="gm-ev">
                before at <code>9b20e4d1c6a8</code>: exit 0
              </span>
            </li>
            <li className="gm-check ok">
              <Glyph verdict="pass" />
              <span className="gm-label">Scope</span>
              <span className="gm-line">All 3 files changed stayed inside the task’s scope</span>
              <span className="gm-ev">
                <code>9b20e4d1c6a8</code> → this commit
              </span>
            </li>
          </ul>

          <footer className="gm-verdict">
            <Glyph verdict="fail" />
            Completion refused. The task stays open.
          </footer>
        </article>
      </div>

      <figcaption className="gm-cap" id="gm-cap">
        The model proposes. Code decides.
      </figcaption>
    </figure>
  );
}

export function Hero() {
  const signedIn = useSignedIn();
  const hero = useRef<HTMLElement>(null);
  return (
    <>
      <div id="sp" aria-hidden="true" />
      <div className="cursor-glow" aria-hidden="true" />
      <section className="hero" id="hero" ref={hero}>
        <AgentField host={hero} />
        <i className="orb o1" data-speed="-0.22" aria-hidden="true" />
        <i className="orb o2" data-speed="-0.38" aria-hidden="true" />
        <div className="wrap">
          <div className="hero-copy">
            <a className="badge" href="/docs/concepts">
              <em>New</em> Verifiable grounding + compliance traceability{' '}
              <i className="fa-solid fa-arrow-right" style={{ fontSize: 11 }} />
            </a>
            <Split
              as="h1"
              className="display"
              now
              lines={[['A spec pipeline'], ['that ', { hl: 'proves its claims.' }]]}
            />
            <p className="lead">
              {BRAND} turns a feature request into requirements, design and tasks. Every statement
              about your codebase is checked against a real <code>file:line</code>. Every approval
              is enforced by the server, not by trust.
            </p>
            <div className="cta-row">
              {signedIn ? (
                <a className="btn dark mag" href="/workspace">
                  Open dashboard <i className="fa-solid fa-arrow-right" />
                </a>
              ) : (
                <a className="btn dark mag" href="/sign-up">
                  <i className="fa-solid fa-user-plus" /> Get started free
                </a>
              )}
              <a className="btn mag" href="/docs">
                <i className="fa-solid fa-book-open" /> Read the docs
              </a>
            </div>
          </div>

          <div className="hero-stage" id="hero-stage">
            <a className="fchip c1" href="#modes" data-speed="-0.14">
              <Glyph verdict="pass" /> Claim verified <code>tds.ts:L9-17</code>
            </a>
            <a className="fchip c2 bad" href="/docs/concepts#edit-hook" data-speed="-0.3">
              <Glyph verdict="fail" /> Edit held at the gate &middot;{' '}
              <code>REQ_AWAITING_APPROVAL</code>
            </a>
            <a className="fchip c3" href="/docs/concepts#approvals" data-speed="-0.2">
              <Glyph verdict="pass" /> Approved &middot; sha256 <code>9f3a1c7e</code>
            </a>
            <GateRecord />
          </div>

          <p className="trust">Borrows the best of</p>
          <Marquee
            items={['Spec Kit', 'OpenSpec', 'Kiro', 'Claude Code', 'MCP', 'Aider repo map']}
            cls="logos-mq"
            link
          />
        </div>
      </section>
    </>
  );
}
