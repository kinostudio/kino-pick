import { QRCodeSVG } from 'qrcode.react';

/** Encode the same share URL locally; never send an invitation to a QR service. */
export function ShareQrCode({
  value,
  label,
}: {
  value: string;
  label: string;
}) {
  if (!value) return null;
  // Bound custom-password URLs before the QR encoder can reject oversized input.
  if (new TextEncoder().encode(value).length > 1800)
    return (
      <p role="status" className="mt-2 text-sm text-stone-600">
        連結較長，請複製分享連結。
      </p>
    );
  return (
    <div className="share-invite-qr">
      <QRCodeSVG
        value={value}
        size={128}
        level="M"
        marginSize={4}
        role="img"
        aria-label={`${label} 分享 QR Code`}
      />
      <span aria-hidden="true">QR Code</span>
    </div>
  );
}
