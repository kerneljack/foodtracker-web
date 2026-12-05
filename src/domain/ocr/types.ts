/** A piece of text found in a photo: what it says, how sure the reader was (0..1), and where it is (image pixels). */
export interface OcrBox {
  text: string;
  confidence: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}
