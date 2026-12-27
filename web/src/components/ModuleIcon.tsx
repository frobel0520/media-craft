import type { ModuleId } from '../lib/modules';

export function ModuleIcon({ id }: { id: ModuleId }) {
  switch (id) {
    case 'image':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="3" y="4" width="18" height="16" rx="3" />
          <circle cx="8.5" cy="9.5" r="1.5" />
          <path d="m21 15-4.5-4.5L9 18" />
        </svg>
      );
    case 'cutout':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
          <rect x="3" y="3" width="18" height="18" rx="4" strokeDasharray="4 2" />
          <circle cx="12" cy="12" r="5" />
        </svg>
      );
    case 'id-photo':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="5" y="3" width="14" height="18" rx="2.5" />
          <circle cx="12" cy="10" r="3" />
          <path d="M7.5 21c.4-3 2.2-4.5 4.5-4.5s4.1 1.5 4.5 4.5" />
        </svg>
      );
    case 'retouch':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="m3 21 4-1 13-13a2.1 2.1 0 0 0-3-3L4 17zM14 7l3 3M3 21h8" />
        </svg>
      );
    case 'redact':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="3" y="4" width="18" height="16" rx="3" />
          <path d="M8 8.5h4v3.5h4v3.5h-4V12H8Z" fill="currentColor" stroke="none" />
          <path d="M8 8.5h8v7H8Z" />
        </svg>
      );
    case 'scan':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3 8V5a2 2 0 0 1 2-2h3M16 3h3a2 2 0 0 1 2 2v3M21 16v3a2 2 0 0 1-2 2h-3M8 21H5a2 2 0 0 1-2-2v-3" />
          <path d="M8 7.5h8l1 9H7ZM3 12h18" />
        </svg>
      );
    case 'id-copy':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="4" y="2.5" width="16" height="19" rx="2.5" />
          <rect x="7" y="5.5" width="10" height="5.5" rx="1.2" />
          <rect x="7" y="13" width="10" height="5.5" rx="1.2" />
        </svg>
      );
    case 'annotate':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M20 11V7a3 3 0 0 0-3-3H6a3 3 0 0 0-3 3v10a3 3 0 0 0 3 3h5" />
          <path d="M7 9h8M11 9v7M21 21l-6-6M15 19v-4h4" />
        </svg>
      );
    case 'video':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="2.5" y="5" width="14" height="14" rx="2.5" />
          <path d="m16.5 10 5-3v10l-5-3v-4Z" />
        </svg>
      );
    case 'svg':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12 3 4 9l8 6 8-6-8-6Z" />
          <path d="m4 15 8 6 8-6" />
        </svg>
      );
    case 'sticker':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M20 13V7a3 3 0 0 0-3-3H7a3 3 0 0 0-3 3v10a3 3 0 0 0 3 3h6zM20 13h-4a3 3 0 0 0-3 3v4M9 9.5v.5M15 9.5v.5M9 13.5c.8.8 1.8 1.2 3 1.2" />
        </svg>
      );
    case 'info':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="9" />
          <path d="M12 11v5M12 7.8v.2" />
        </svg>
      );
    case 'watermark':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="3" y="4" width="18" height="16" rx="3" />
          <path d="M8 15h8M12 8v7" />
        </svg>
      );
    case 'frame':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="3" y="3" width="18" height="18" rx="6" />
          <rect x="7" y="7" width="10" height="10" rx="3" />
        </svg>
      );
    case 'collage':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="3" y="3" width="18" height="18" rx="3" />
          <path d="M11 3v18M11 13h10" />
        </svg>
      );
    case 'split':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3 9V6a3 3 0 0 1 3-3h3M15 3h3a3 3 0 0 1 3 3v3M21 15v3a3 3 0 0 1-3 3h-3M9 21H6a3 3 0 0 1-3-3v-3M12 3v18M3 12h18" />
        </svg>
      );
    case 'favicon':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="4" y="4" width="7" height="7" rx="1.5" />
          <rect x="13" y="4" width="7" height="7" rx="1.5" />
          <rect x="4" y="13" width="7" height="7" rx="1.5" />
          <rect x="13" y="13" width="7" height="7" rx="1.5" />
        </svg>
      );
    case 'gif':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="3" y="5" width="18" height="14" rx="3" />
          <path d="m10 9 5 3-5 3V9Z" />
        </svg>
      );
    case 'video-batch':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="3" y="9" width="18" height="11" rx="2.5" />
          <path d="M5.5 6h13M8 3h8M10.5 12v5l4-2.5-4-2.5Z" />
        </svg>
      );
    case 'video-merge':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M9 6H5.5A2.5 2.5 0 0 0 3 8.5v7A2.5 2.5 0 0 0 5.5 18H9M15 6h3.5A2.5 2.5 0 0 1 21 8.5v7a2.5 2.5 0 0 1-2.5 2.5H15M12 4v16" />
        </svg>
      );
    case 'gif-edit':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M7 3v11.5A2.5 2.5 0 0 0 9.5 17H21M3 7h11.5A2.5 2.5 0 0 1 17 9.5V21M10.5 10.2l3 1.8-3 1.8v-3.6Z" />
        </svg>
      );
    case 'gif-maker':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="3" y="8" width="13" height="12" rx="2.5" />
          <path d="M7 4.5h11A2.5 2.5 0 0 1 20.5 7v9M8 11.5l4 2.5-4 2.5v-5Z" />
        </svg>
      );
    case 'gif-convert':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M4 9.5V8a3 3 0 0 1 3-3h12M16 2l3 3-3 3M20 14.5V16a3 3 0 0 1-3 3H5M8 22l-3-3 3-3M10 9.3l4.5 2.7-4.5 2.7V9.3Z" />
        </svg>
      );
    case 'video-layout':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M11 19H5.5A2.5 2.5 0 0 1 3 16.5v-9A2.5 2.5 0 0 1 5.5 5h13A2.5 2.5 0 0 1 21 7.5V11" />
          <rect x="13.5" y="14" width="8" height="6" rx="1.6" />
          <path d="M9 9.5v4.4l3.6-2.2L9 9.5Z" />
        </svg>
      );
    case 'video-steady':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="6" y="7" width="12" height="10" rx="2.5" />
          <path d="m10.8 10 3.2 2-3.2 2v-4ZM3 9.5c-1 1.7-1 3.3 0 5M21 9.5c1 1.7 1 3.3 0 5M9.5 4c1.7-1 3.3-1 5 0M9.5 20c1.7 1 3.3 1 5 0" />
        </svg>
      );
    case 'video-shots':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="3" y="4" width="8" height="6.5" rx="1.5" />
          <rect x="13" y="4" width="8" height="6.5" rx="1.5" />
          <rect x="3" y="13.5" width="8" height="6.5" rx="1.5" />
          <circle cx="17" cy="16.75" r="3.4" />
          <path d="M17 15v1.75l1.2.8" />
        </svg>
      );
    case 'video-noise':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="3" y="5" width="18" height="14" rx="2.5" />
          <path d="M12 5v14M5.8 8.5h.01M8.8 10.5h.01M6.2 12.5h.01M9 14.8h.01M6 16h.01M15.2 10.2l3 1.8-3 1.8v-3.6Z" />
        </svg>
      );
    case 'video-key':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3 8V6.5A2.5 2.5 0 0 1 5.5 4H7M11 4h2M17 4h1.5A2.5 2.5 0 0 1 21 6.5V8M21 12v2M3 12v2" />
          <circle cx="12" cy="10.5" r="2.7" />
          <path d="M6 20v-.5A4.5 4.5 0 0 1 10.5 15h3a4.5 4.5 0 0 1 4.5 4.5v.5" />
        </svg>
      );
    case 'photo-video':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="3" y="3" width="13" height="11" rx="2.5" />
          <path d="m3.5 11.5 3.5-3 5 5M10 20.5a2 2 0 1 1-2-2 2 2 0 0 1 2 2ZM19.5 18.5a2 2 0 1 1-2-2 2 2 0 0 1 2 2ZM10 20.5v-3l9.5-2v3" />
        </svg>
      );
    case 'audio-video':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="3" y="4" width="18" height="16" rx="3" />
          <path d="M7.5 11v2M10.5 8.5v7M13.5 10v4M16.5 9v6" />
        </svg>
      );
    case 'subtitle':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="3" y="5" width="18" height="14" rx="2" />
          <path d="M7 11.5h4M14 11.5h3M7 15.5h2M12 15.5h5" />
        </svg>
      );
    case 'vector':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M5 17c0-7 3.5-11 7-11s7 4 7 11M4 6h5.5M14.5 6H20" />
          <path d="M9.5 4h5v4h-5zM3 17h4v4H3zM17 17h4v4h-4z" />
        </svg>
      );
    case 'colors':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M11.5 7.5l5 5M13 9l-8 8v2.5h2.5l8-8M14 5.5l1.6-1.6a2 2 0 0 1 2.9 0l1.6 1.6a2 2 0 0 1 0 2.9L18.5 10" />
        </svg>
      );
    case 'qr-code':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2.5v2.5M20 14v2M14 20h2M20 20v-1" />
        </svg>
      );
    case 'photo-notes':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M20 10V6.5A1.5 1.5 0 0 0 18.5 5h-13A1.5 1.5 0 0 0 4 6.5v12A1.5 1.5 0 0 0 5.5 20H11M8 3v4M16 3v4M4 10h16M14 20l.6-2.6 4.4-4.4 2 2-4.4 4.4z" />
        </svg>
      );
    case 'raw':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3 8.5A1.5 1.5 0 0 1 4.5 7h2.6l1.5-2.5h6.8L16.9 7h2.6A1.5 1.5 0 0 1 21 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5zM12 9.5v6M9.5 13l2.5 2.5 2.5-2.5" />
        </svg>
      );
    case 'code-reader':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4M8 8h3v3H8zM13.5 8H16v2.5M8 13.5V16h2.5M13.5 13.5H16V16M3 12h18" />
        </svg>
      );
    case 'labels':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M5 3h14v12l-6 6H5zM19 15h-6v6M8.5 7v5M11.5 7v5M15.5 7v5" />
        </svg>
      );
    case 'barcode':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M4 5v14M7.5 5v11M11 5v11M14 5v11M17 5v11M20 5v14M8 19.5h8" />
        </svg>
      );
    case 'pdf':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M6 3h8l4 4v14H6zM14 3v5h4M9 12h6M9 16h6" />
        </svg>
      );
    case 'audio':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M4 12v2M8 8v8M12 5v14M16 9v6M20 11v2" />
        </svg>
      );
    case 'video-split':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M9 5H5a2.5 2.5 0 0 0-2.5 2.5v9A2.5 2.5 0 0 0 5 19h4M15 5h4a2.5 2.5 0 0 1 2.5 2.5v9A2.5 2.5 0 0 1 19 19h-4M12 3v3M12 10.5v3M12 18v3" />
        </svg>
      );
    case 'audio-batch':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="3" y="9" width="18" height="11" rx="2.5" />
          <path d="M5.5 6h13M8 3h8M8 13v3M12 12v5M16 13v3" />
        </svg>
      );
    case 'audio-split':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3 10v4M6 7v10M9 10v4M15 10v4M18 7v10M21 10v4M12 3v18" />
        </svg>
      );
    case 'duplicates':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="3" y="3" width="12" height="12" rx="2.5" />
          <path d="M19 9.2a2.5 2.5 0 0 1 2 2.4v6.9a2.5 2.5 0 0 1-2.5 2.5h-6.9a2.5 2.5 0 0 1-2.4-2" />
          <path d="m6.2 9.2 2 2 3.8-4" />
        </svg>
      );
    case 'rename':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M13 6H5a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h8" />
          <path d="M19 6a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2" />
          <path d="M16 3v18M14 3h4M14 21h4M7 10v4" />
        </svg>
      );
    case 'audio-tags':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M9 17V5l8-2v5" />
          <circle cx="6.5" cy="17" r="2.5" />
          <path d="M13.5 13h7M13.5 17h7M13.5 21h4" />
        </svg>
      );
    case 'audio-mix':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="4.5" y="3" width="5" height="9" rx="2.5" />
          <path d="M2 10a5 5 0 0 0 10 0M7 15v4M4.5 19h5" />
          <path d="M17 18V8l4.5-1" />
          <circle cx="15" cy="18" r="2" />
        </svg>
      );
    case 'audio-merge':
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3 10v4M6 7v10M9 10v4M15 10v4M18 7v10M21 10v4M12 4v2M12 9v2M12 14v2M12 19v1" />
        </svg>
      );
  }
}
