import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import {
  isUploadFileCountAllowed,
  MAX_UPLOAD_FILES,
  type UploadResult,
  validateUploadFile,
} from "../shared/schemas/upload.ts";
import { useApi } from "./api-provider.tsx";
import { OUTCOME_MESSAGES, REJECTION_MESSAGES } from "./messages.ts";
import { DOCUMENTS_KEY } from "./use-documents.ts";

export function DropZone() {
  const api = useApi();
  const queryClient = useQueryClient();
  const [outcomes, setOutcomes] = useState<UploadResult[]>([]);
  const [countError, setCountError] = useState(false);
  const [dragOver, setDragOver] = useState(false);

  const upload = useMutation({
    mutationFn: (batch: { valid: File[]; rejected: UploadResult[] }) =>
      api.uploadDocuments(batch.valid),
    onSuccess: async (response, batch) => {
      setOutcomes([...batch.rejected, ...response.results]);
      await queryClient.invalidateQueries({ queryKey: DOCUMENTS_KEY });
    },
  });

  function handleFiles(files: File[]) {
    const countAllowed = isUploadFileCountAllowed(files.length);
    setCountError(!countAllowed);
    if (!countAllowed) {
      setOutcomes([]);
      return;
    }

    // The server validates again; checking here saves sending bytes it would refuse.
    const valid: File[] = [];
    const rejected: UploadResult[] = [];
    for (const file of files) {
      const check = validateUploadFile({
        filename: file.name,
        mimeType: file.type,
        sizeBytes: file.size,
      });
      if (check.ok) valid.push(file);
      else rejected.push({ filename: file.name, outcome: "rejected", error: { code: check.code } });
    }
    setOutcomes(rejected);
    if (valid.length > 0) upload.mutate({ valid, rejected });
  }

  return (
    <section className="mb-6">
      <label
        className={`block cursor-pointer rounded border-2 border-dashed border-lime p-6 text-center focus-within:ring-2 focus-within:ring-lime ${
          dragOver ? "bg-lime text-charcoal" : ""
        }`}
        onDragOver={(event) => {
          event.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(event) => {
          event.preventDefault();
          setDragOver(false);
          handleFiles([...event.dataTransfer.files]);
        }}
      >
        <span>Drop files here or choose files</span>
        <input
          type="file"
          multiple
          className="sr-only"
          onChange={(event) => {
            handleFiles([...(event.target.files ?? [])]);
            // Lets the same file be picked again after a failed attempt.
            event.target.value = "";
          }}
        />
      </label>
      {upload.isPending && <p className="mt-3">Uploading...</p>}
      {countError && <p className="mt-3">Upload up to {MAX_UPLOAD_FILES} files at a time.</p>}
      <ul className="mt-3 space-y-1">
        {outcomes.map((result) => (
          <li key={result.filename} aria-label={result.filename}>
            <span className="font-medium">{result.filename}</span>{" "}
            {result.outcome === "rejected"
              ? `Rejected: ${REJECTION_MESSAGES[result.error.code]}`
              : OUTCOME_MESSAGES[result.outcome]}
          </li>
        ))}
      </ul>
    </section>
  );
}
