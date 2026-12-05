export default function Logo({ size = 28 }: { size?: number }) {
  return (
    <img
      src="/ellora-logo.png"
      alt="ELLORA"
      draggable={false}
      style={{ height: size, width: 'auto', display: 'block' }}
    />
  );
}
