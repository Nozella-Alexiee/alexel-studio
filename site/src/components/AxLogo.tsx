interface AxLogoProps {
  className?: string;
}

/** Official Alexel Studio AX Shared-Spine Swiss Monogram */
export function AxLogo({ className = "brand-svg" }: AxLogoProps) {
  return (
    <svg className={className} viewBox="0 0 106 96" fill="none" aria-hidden="true">
      <polygon points="38,16 51,16 23,80 10,80" fill="currentColor" />
      <polygon points="32.6,58 47.2,58 41.3,67 28.7,67" fill="currentColor" />
      <polygon points="38,16 51,16 93,80 80,80" fill="currentColor" />
      <polygon points="80,16 93,16 74.25,44.57 67.75,34.67" fill="currentColor" />
      <polygon points="56.75,51.43 63.25,61.33 51,80 38,80" fill="currentColor" />
    </svg>
  );
}
