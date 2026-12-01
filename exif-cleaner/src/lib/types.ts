export type OutputFormat = "jpg" | "png" | "webp";

export type MetadataSummary = {
  hasExif: boolean | null;
  hasGps: boolean | null;
  tagCount: number | null;
  camera: string | null;
  capturedAt: string | null;
  orientation: string | null;
};

export type SanitizableImage = {
  id: string;
  sourceFile: File;
  workingFile: File;
  fileName: string;
  width: number;
  height: number;
  fileSize: number;
  thumbnail: string;
  outputFormat: OutputFormat;
  metadata: MetadataSummary;
};
