import type { CertificatePublicView } from '@diva/contracts';

/** LinkedIn's "add a certification" form. It gets the public verify link, never the holder's private one. */
export function linkedInUrl(view: CertificatePublicView) {
  const issued = new Date(view.issuedAt);
  const params = new URLSearchParams({
    startTask: 'CERTIFICATION_NAME',
    name: view.courseName,
    organizationName: view.issuerName,
    ...(Number.isNaN(issued.getTime()) ? {} : { issueYear: String(issued.getUTCFullYear()), issueMonth: String(issued.getUTCMonth() + 1) }),
    certUrl: view.verifyUrl,
    certId: view.certificateNumber,
  });
  return `https://www.linkedin.com/profile/add?${params}`;
}

// The drawing is styled by the app's stylesheet, which an image file cannot see: copy the styles onto it.
const PROPERTIES = ['fill', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'stroke-dasharray', 'font-family', 'font-size', 'font-weight', 'letter-spacing', 'stop-color'];

function selfContained(svg: SVGSVGElement, width: number, height: number) {
  const copy = svg.cloneNode(true) as SVGSVGElement;
  const originals = [svg, ...svg.querySelectorAll('*')];
  [copy, ...copy.querySelectorAll('*')].forEach((element, index) => {
    const style = getComputedStyle(originals[index]!);
    for (const property of PROPERTIES) {
      // A gradient reference computes to an absolute URL in some browsers; the attribute already holds the local one.
      if ((property === 'stroke' || property === 'fill') && element.getAttribute(property)?.startsWith('url(')) continue;
      (element as SVGElement).style.setProperty(property, style.getPropertyValue(property));
    }
  });
  copy.setAttribute('width', String(width));
  copy.setAttribute('height', String(height));
  return new XMLSerializer().serializeToString(copy);
}

/** Renders the certificate drawing to a PNG in the browser and hands it to the viewer as a download. */
export async function downloadImage(svg: SVGSVGElement, fileName: string) {
  const width = 2400;
  const height = 1700;
  const image = new Image();
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(selfContained(svg, width, height))}`;
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  canvas.getContext('2d')!.drawImage(image, 0, 0, width, height);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('The browser could not create the image.');
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = fileName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
