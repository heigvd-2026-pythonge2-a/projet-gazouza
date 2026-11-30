// "Invoquer l'équipe" and "À propos de Psice" (#363): one window with the four authors, their
// roles, the version, the licence and the repository. Ctrl+Shift+E opens it with the names
// arriving one by one; the status bar button opens it without the animation. Escape or a click
// closes it.

import { useEffect } from "react";
import { createPortal } from "react-dom";

import { version } from "../../package.json";
import { REPOSITORY_URL, TEAM } from "./team";
import { COLORS, UI } from "./theme";

// Each name rises after the previous one, then the roles fade in. Nothing moves for those who
// asked their system for less motion.
const ANIMATION_CSS = `
@keyframes psice-team-rise {
  from { opacity: 0; transform: translateY(12px) scale(0.96); }
  to { opacity: 1; transform: none; }
}
@keyframes psice-team-spark {
  0% { opacity: 0; transform: scale(0.4); }
  60% { opacity: 1; transform: scale(1.25); }
  100% { opacity: 1; transform: none; }
}
.psice-team-animated .psice-team-member {
  animation: psice-team-rise 420ms cubic-bezier(0.2, 0.8, 0.3, 1.2) both;
}
.psice-team-animated .psice-team-logo { animation: psice-team-spark 500ms ease-out both; }
@media (prefers-reduced-motion: reduce) {
  .psice-team-animated .psice-team-member,
  .psice-team-animated .psice-team-logo { animation: none; }
}
`;

// The letters "sice" of the full logo, as outlines (assets/brand/psice-logo.svg).
const LETTERS = [
  {
    transform: "translate(638.99 575) scale(0.146484 -0.146484)",
    d: "M87 32V247Q217 148 374 148Q584 148 584 272Q584 307 566.0 331.5Q548 356 517.5 375.0Q487 394 445.5 409.0Q404 424 353 443Q290 468 239.5 496.0Q189 524 155.5 559.5Q122 595 105.0 640.0Q88 685 88 745Q88 819 123.0 875.5Q158 932 217.0 970.5Q276 1009 351.0 1028.5Q426 1048 506 1048Q648 1048 760 1005V802Q652 876 512 876Q468 876 432.5 867.0Q397 858 372.0 842.0Q347 826 333.0 803.5Q319 781 319 754Q319 721 333.0 698.0Q347 675 374.5 657.5Q402 640 440.5 625.5Q479 611 529 594Q595 567 647.5 539.0Q700 511 737.0 475.5Q774 440 794.0 393.5Q814 347 814 283Q814 205 778.0 147.0Q742 89 682.0 51.0Q622 13 543.5 -5.5Q465 -24 378 -24Q210 -24 87 32Z",
  },
  { transform: "translate(767.99 575) scale(0.146484 -0.146484)", d: "M383 0H151V1024H383Z" },
  {
    transform: "translate(845.99 575) scale(0.146484 -0.146484)",
    d: "M884 47Q761 -24 593 -24Q365 -24 225.0 118.5Q85 261 85 488Q85 741 235.5 894.5Q386 1048 638 1048Q778 1048 885 999V783Q778 863 657 863Q510 863 416.0 763.5Q322 664 322 503Q322 344 410.5 252.0Q499 160 648 160Q773 160 884 249Z",
  },
  {
    transform: "translate(986.99 575) scale(0.146484 -0.146484)",
    d: "M1018 449H320Q324 307 407.5 230.0Q491 153 637 153Q801 153 938 251V64Q798 -24 568 -24Q342 -24 213.5 115.5Q85 255 85 508Q85 747 226.5 897.5Q368 1048 578 1048Q788 1048 903.0 913.0Q1018 778 1018 538ZM794 613Q793 738 735.0 807.5Q677 877 575 877Q475 877 405.5 804.0Q336 731 320 613Z",
  },
];

/** The full "Psice" logo (assets/brand/psice-logo.svg), in the colors of the current theme. */
function Logo() {
  return (
    <svg
      className="psice-team-logo"
      viewBox="420.01 299.8 765.99 349.2"
      width={110}
      height={50}
      aria-hidden="true"
      style={{ flex: "none" }}
    >
      <path
        d="M490.01 557.00V357.80H552.01A62.99 62.99 0 0 1 552.01 483.78H490.01"
        fill="none"
        stroke={COLORS.text}
        strokeWidth={36}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="490.01" cy="483.78" r="26" fill={COLORS.selected} />
      <circle
        cx="490.01"
        cy="579.00"
        r="22"
        fill="none"
        stroke={COLORS.selected}
        strokeWidth={16}
      />
      <g fill={COLORS.text}>
        {LETTERS.map((letter) => (
          <path key={letter.transform} transform={letter.transform} d={letter.d} />
        ))}
      </g>
      <circle
        cx="807.5"
        cy="373.5"
        r="19.55"
        fill={COLORS.pin}
        fillOpacity={0.15}
        stroke={COLORS.pin}
        strokeWidth={6}
      />
    </svg>
  );
}

export function TeamDialog({ animated, onClose }: { animated: boolean; onClose: () => void }) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // Keep the editor's shortcuts off while the window is shown: its Escape would also clear
      // the selection.
      e.stopPropagation();
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onClose]);

  // In the page's body, like the unsaved changes question (CloseDialog.tsx): the status bar
  // clips what overflows it.
  return createPortal(
    <div
      data-testid="team-backdrop"
      onClick={onClose}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 50,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: "rgba(0, 0, 0, 0.3)",
        // Outside the app's root, which sets it (App.tsx).
        fontFamily: '"Segoe UI", system-ui, sans-serif',
        cursor: "pointer",
      }}
    >
      <style>{ANIMATION_CSS}</style>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="psice-team-title"
        className={animated ? "psice-team-animated" : undefined}
        style={{
          width: 440,
          maxWidth: "calc(100vw - 32px)",
          padding: "18px 20px 14px",
          background: UI.surface,
          border: `1px solid ${UI.border}`,
          borderRadius: 8,
          boxShadow: `0 8px 24px ${UI.shadow}`,
          fontSize: 13,
          color: COLORS.text,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 12 }}>
          <Logo />
          <div>
            <h2 id="psice-team-title" style={{ margin: 0, fontSize: 16, fontWeight: 600 }}>
              {animated ? "L'équipe Psice" : "À propos de Psice"}
            </h2>
            <div style={{ color: UI.muted, fontSize: 12 }}>
              Simulateur de circuits pour débutants · version {version}
            </div>
          </div>
        </div>
        <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
          {TEAM.map((member, i) => (
            <li
              key={member.name}
              className="psice-team-member"
              style={{
                padding: "6px 0",
                borderTop: i === 0 ? "none" : `1px solid ${UI.border}`,
                animationDelay: `${150 + i * 220}ms`,
              }}
            >
              <div style={{ fontWeight: 600 }}>{member.name}</div>
              <div style={{ color: UI.muted, fontSize: 12 }}>{member.role}</div>
            </li>
          ))}
        </ul>
        <p style={{ margin: "12px 0 0", color: UI.muted, fontSize: 11, lineHeight: 1.5 }}>
          Projet HEIG-VD, 2026. Logiciel libre sous licence MIT : vous pouvez le copier et le
          modifier, à condition de garder les noms des auteurs.
          <br />
          <a
            href={REPOSITORY_URL}
            target="_blank"
            rel="noreferrer"
            // The link opens the repository; the click must not also close the window first.
            onClick={(e) => e.stopPropagation()}
            style={{ color: COLORS.selected }}
          >
            {REPOSITORY_URL.replace("https://", "")}
          </a>
        </p>
        <div style={{ marginTop: 8, textAlign: "right", color: UI.muted, fontSize: 11 }}>
          Échap ou clic pour fermer
        </div>
      </div>
    </div>,
    document.body,
  );
}
