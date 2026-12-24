import type { ManagerRouteKey } from "../lib/appManifest";

export function NavIcon({ routeKey }: { routeKey: ManagerRouteKey }) {
  switch (routeKey) {
    case "inbox":
      return <InboxIcon />;
    case "schedule":
      return (
        <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
          <rect
            x="2"
            y="3"
            width="12"
            height="11"
            rx="1.8"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.3"
          />
          <path
            d="M5 1.8v2.4M11 1.8v2.4M2 6.5h12"
            stroke="currentColor"
            strokeWidth="1.3"
            strokeLinecap="round"
          />
        </svg>
      );
    case "schedules":
      return (
        <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
          <path
            d="M2.5 4.2h11M2.5 8h11M2.5 11.8h7.5"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinecap="round"
          />
        </svg>
      );
    case "employees":
      return (
        <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
          <circle
            cx="6"
            cy="5.4"
            r="2.3"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.3"
          />
          <path
            d="M2.2 13.2c.4-2.1 1.9-3.4 3.8-3.4s3.4 1.3 3.8 3.4M10.8 4.4a2 2 0 0 1 0 3.7M11.6 10c1.3.3 2.2 1.3 2.5 3.1"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.3"
            strokeLinecap="round"
          />
        </svg>
      );
    case "availability_pto":
      return (
        <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
          <circle
            cx="8"
            cy="8"
            r="6"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.3"
          />
          <path
            d="M8 4.6V8l2.5 1.6"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.3"
            strokeLinecap="round"
          />
        </svg>
      );
    case "shift_templates":
      return (
        <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
          <rect
            x="2"
            y="2.5"
            width="5.2"
            height="4.8"
            rx="1"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.3"
          />
          <rect
            x="8.8"
            y="2.5"
            width="5.2"
            height="4.8"
            rx="1"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.3"
          />
          <rect
            x="2"
            y="9"
            width="12"
            height="4.5"
            rx="1"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.3"
          />
        </svg>
      );
    case "positions_coverage":
      return (
        <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
          <path
            d="M3 3h10v10H3zM3 7h10M7.5 7v6"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.3"
            strokeLinejoin="round"
          />
        </svg>
      );
    case "holidays":
      return (
        <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
          <path
            d="M8 1.8l1.7 3.7 4 .5-3 2.8.8 4L8 10.9 4.5 12.8l.8-4-3-2.8 4-.5z"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.25"
            strokeLinejoin="round"
          />
        </svg>
      );
    case "backup":
      return (
        <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
          <path
            d="M3 3h8l2 2v8H3z"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.3"
            strokeLinejoin="round"
          />
          <path
            d="M5.5 3v3.5h5V3M5.5 13V9.5h5V13"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.2"
          />
        </svg>
      );
    case "settings":
      return (
        <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
          <circle
            cx="8"
            cy="8"
            r="2.3"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.3"
          />
          <path
            d="M8 1.8v1.7M8 12.5v1.7M1.8 8h1.7M12.5 8h1.7M3.6 3.6l1.2 1.2M11.2 11.2l1.2 1.2M12.4 3.6l-1.2 1.2M4.8 11.2l-1.2 1.2"
            stroke="currentColor"
            strokeWidth="1.3"
            strokeLinecap="round"
          />
        </svg>
      );
    case "about":
      return (
        <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
          <circle
            cx="8"
            cy="8"
            r="6.2"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.3"
          />
          <path
            d="M8 7.2v3.6"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinecap="round"
          />
          <circle cx="8" cy="5.1" r="0.8" fill="currentColor" />
        </svg>
      );
  }
}

export function InboxIcon() {
  return (
    <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M2.2 9.2 3.8 3.2h8.4l1.6 6v3.6a1 1 0 0 1-1 1H3.2a1 1 0 0 1-1-1V9.2Z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
      <path
        d="M2.2 9.2h3.4l1 1.8h2.8l1-1.8h3.4"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function KeyboardIcon() {
  return (
    <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
      <rect
        x="1.6"
        y="3.6"
        width="12.8"
        height="8.8"
        rx="1.6"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
      />
      <path
        d="M4.2 6.5h1M7.5 6.5h1M10.8 6.5h1M5.2 9.6h5.6"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function HelpIcon() {
  return (
    <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
      <circle
        cx="8"
        cy="8"
        r="6.2"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
      />
      <path
        d="M6.2 6.3a1.9 1.9 0 0 1 3.7.4c0 1.3-1.9 1.6-1.9 2.8"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
      />
      <circle cx="8" cy="11.7" r="0.8" fill="currentColor" />
    </svg>
  );
}

export function WelcomeIcon() {
  return (
    <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M8 2l1.3 3.2L12.5 6.5l-3.2 1.3L8 11l-1.3-3.2L3.5 6.5l3.2-1.3zM12.5 10.5l.6 1.4 1.4.6-1.4.6-.6 1.4-.6-1.4-1.4-.6 1.4-.6z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function PaletteIcon() {
  return (
    <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M8 2a6 6 0 1 0 0 12h1.2a1.4 1.4 0 0 0 1-2.4 1.3 1.3 0 0 1 1-2.2h1.3A2.5 2.5 0 0 0 14 7.1 6 6 0 0 0 8 2z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.25"
      />
      <circle cx="5.5" cy="6.5" r="0.8" fill="currentColor" />
      <circle cx="8" cy="4.8" r="0.8" fill="currentColor" />
      <circle cx="10.7" cy="6.4" r="0.8" fill="currentColor" />
      <circle cx="5.6" cy="9.7" r="0.8" fill="currentColor" />
    </svg>
  );
}

export function SearchIcon() {
  return (
    <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
      <circle
        cx="7"
        cy="7"
        r="4.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.35"
      />
      <path
        d="M10.4 10.4L13.8 13.8"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function RailToggleIcon({ collapsed }: { collapsed: boolean }) {
  return (
    <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
      <rect
        x="2"
        y="2.5"
        width="12"
        height="11"
        rx="1.8"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
      />
      <path d="M6 2.5v11" stroke="currentColor" strokeWidth="1.3" />
      <path
        d={collapsed ? "M8.8 6l2 2-2 2" : "M10.8 6l-2 2 2 2"}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** Three sliders, for the page that gathers every setup screen. */
export function SetupIcon() {
  return (
    <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M2.2 4.4h5M11.4 4.4h2.4M2.2 8h1.4M7.8 8h6M2.2 11.6h6.4M12.8 11.6h1"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="round"
      />
      <g fill="none" stroke="currentColor" strokeWidth="1.3">
        <circle cx="9.3" cy="4.4" r="1.6" />
        <circle cx="5.7" cy="8" r="1.6" />
        <circle cx="10.7" cy="11.6" r="1.6" />
      </g>
    </svg>
  );
}

/** The small icons of the schedule's top row. */
function LineIcon({ path }: { path: string }) {
  return (
    <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d={path}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function UndoIcon() {
  return (
    <LineIcon path="M5.5 3 2.8 5.7l2.7 2.7M3 5.7h6.3a3.6 3.6 0 0 1 0 7.2H6" />
  );
}

export function RedoIcon() {
  return (
    <LineIcon path="m10.5 3 2.7 2.7-2.7 2.7M13 5.7H6.7a3.6 3.6 0 0 0 0 7.2H10" />
  );
}

export function PhoneIcon() {
  return (
    <LineIcon path="M4 2.5h2l1 3-1.5 1a8 8 0 0 0 4 4l1-1.5 3 1v2a1.5 1.5 0 0 1-1.5 1.5A9.5 9.5 0 0 1 2.5 4 1.5 1.5 0 0 1 4 2.5Z" />
  );
}

export function PrintIcon() {
  return (
    <LineIcon path="M4.7 6V2.5h6.6V6M4.7 11.5H3.3A1.3 1.3 0 0 1 2 10.2V7.3A1.3 1.3 0 0 1 3.3 6h9.4A1.3 1.3 0 0 1 14 7.3v2.9a1.3 1.3 0 0 1-1.3 1.3h-1.4M4.7 9.5h6.6v4H4.7Z" />
  );
}

export function BackIcon() {
  return <LineIcon path="M10 3 5 8l5 5" />;
}

export function CheckIcon() {
  return <LineIcon path="m3 8.5 3.2 3.2L13 5" />;
}

export function QuestionIcon() {
  return (
    <LineIcon path="M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12ZM6.3 6.4a1.75 1.75 0 1 1 2.5 1.6c-.5.25-.8.6-.8 1.1M8 11.2v.1" />
  );
}
