import { useState, useRef, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Paperclip, Upload, X, FileText, Image, File, Loader2, Download, Trash2 } from 'lucide-react';
import { api } from '../utils/api';
import { useTaskStore } from '../store/taskStore';
import { useAuthStore } from '../store/authStore';
import { formatDistanceToNow, parseISO } from 'date-fns';
import { de } from 'date-fns/locale';
import { Lock } from 'lucide-react';
import { usePlan } from '../hooks/usePlan';
import UpgradeModal from './UpgradeModal';
import ProBadge from './ProBadge';
import AttachmentViewer from './AttachmentViewer';

const FILE_ICONS = {
  'image/': Image,
  'application/pdf': FileText,
  'text/': FileText,
};

function getFileIcon(mimeType) {
  for (const [prefix, Icon] of Object.entries(FILE_ICONS)) {
    if (mimeType.startsWith(prefix)) return Icon;
  }
  return File;
}

function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// canEdit: darf Dateien anhaengen (bei Gruppen-Eintraegen Rollenrecht
// "Dateien anhaengen"). Loeschen darf man wie auf dem Server nur eigene
// Dateien oder als Eigentuemer des Eintrags (isTaskOwner).
export default function TaskAttachments({ taskId, canEdit = true, isTaskOwner = true, compact = false }) {
  const currentUserId = useAuthStore((s) => (s.user?.id != null ? String(s.user.id) : ''));
  const canDeleteAttachment = (att) => isTaskOwner
    || (!!currentUserId && att?.user_id != null && String(att.user_id) === currentUserId);
  const [attachments, setAttachments] = useState([]);
  const [uploading, setUploading] = useState(false);
  const [loading, setLoading] = useState(true);
  const fileRef = useRef(null);
  const addToast = useTaskStore((s) => s.addToast);
  const { can: canPlan } = usePlan();
  const canAttachments = canPlan('attachments');
  const [showUpgrade, setShowUpgrade] = useState(false);
  // Vorschaubilder, die nicht laden (z. B. abgelaufenes Download-Token):
  // einmal die Liste mit frischen URLs neu holen, danach Icon statt kaputtem Bild.
  const [brokenThumbs, setBrokenThumbs] = useState(() => new Set());
  const thumbRetried = useRef(new Set());
  const loadedAt = useRef(0);
  const [viewer, setViewer] = useState(null); // { images, startIndex }

  const handleThumbError = (attId) => {
    if (!thumbRetried.current.has(attId)) {
      thumbRetried.current.add(attId);
      loadAttachments();
      return;
    }
    setBrokenThumbs((prev) => new Set(prev).add(attId));
  };

  useEffect(() => {
    if (taskId) loadAttachments();
  }, [taskId]);

  const loadAttachments = async () => {
    try {
      const data = await api.getAttachments(taskId);
      const list = data.attachments || [];
      setAttachments(list);
      loadedAt.current = Date.now();
      return list;
    } catch {
      // Table might not exist yet
    } finally {
      setLoading(false);
    }
  };

  const handleFileSelect = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (file.size > 4 * 1024 * 1024) {
      addToast('Datei zu groß (max. 4 MB)', 'error');
      return;
    }

    setUploading(true);
    try {
      const base64 = await fileToBase64(file);
      const result = await api.uploadAttachment(taskId, {
        file_name: file.name,
        file_type: file.type || 'application/octet-stream',
        file_data: base64,
      });
      setAttachments((prev) => [...prev, result.attachment]);
      addToast(`"${file.name}" angehängt`);
    } catch (err) {
      addToast(err.message || 'Upload fehlgeschlagen', 'error');
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const handleDelete = async (attachmentId, fileName) => {
    try {
      await api.deleteAttachment(taskId, attachmentId);
      setAttachments((prev) => prev.filter((a) => a.id !== attachmentId));
      addToast(`"${fileName}" entfernt`);
    } catch (err) {
      addToast(err.message || 'Löschen fehlgeschlagen', 'error');
    }
  };

  // Download-Links sind 15 Min gültig → ab 10 Min frische Liste holen
  const isStale = () => Date.now() - loadedAt.current > 10 * 60 * 1000;
  const urlOf = (att) => api.getAttachmentUrl(taskId, att.id, att.download_url);

  const openImage = (list, attId) => {
    const images = list
      .filter((a) => a.file_type?.startsWith('image/'))
      .map((a) => ({ id: a.id, file_name: a.file_name, file_size: a.file_size, url: urlOf(a) }));
    const startIndex = Math.max(0, images.findIndex((i) => i.id === attId));
    if (images.length) setViewer({ images, startIndex });
  };

  const handleOpen = async (attachment) => {
    const isImg = attachment.file_type?.startsWith('image/');
    if (isImg) {
      // Bilder: In-App-Ansicht, vorher ggf. frische Links
      const list = isStale() ? (await loadAttachments()) || attachments : attachments;
      openImage(list, attachment.id);
      return;
    }
    // PDFs & andere Dateien: neuer Tab / Download. Synchron öffnen
    // (Popup-Blocker); ist die Liste alt, zuerst ein leeres Fenster
    // reservieren und nach dem Nachladen die frische URL setzen.
    if (!isStale()) {
      window.open(urlOf(attachment), '_blank');
      return;
    }
    const win = window.open('', '_blank');
    const list = await loadAttachments();
    const fresh = list?.find((a) => a.id === attachment.id) || attachment;
    if (win) win.location.href = urlOf(fresh);
    else window.open(urlOf(fresh), '_blank');
  };

  // Compact mode: just show count + paperclip icon (for TaskCard)
  if (compact) {
    if (attachments.length === 0) return null;
    return (
      <span className="task-attachment-badge">
        <Paperclip size={12} />
        {attachments.length}
      </span>
    );
  }

  // In read-only mode, don't render anything until we know there are attachments.
  // Otherwise the section appears briefly and then vanishes (layout jump).
  if (loading && !canEdit) return null;
  const shouldRenderSection = canEdit || attachments.length > 0;
  if (!shouldRenderSection) return null;

  return (
    <div className="task-attachments">
      <div className="task-attachments-header">
        <Paperclip size={14} />
        <span>Dateien</span>
        <span className="task-attachments-count">{attachments.length}/10</span>
      </div>


      {/* File List */}
      <AnimatePresence>
        {attachments.map((att) => {
          const Icon = getFileIcon(att.file_type);
          const isImage = att.file_type.startsWith('image/') && !brokenThumbs.has(att.id);
          return (
            <motion.div
              key={att.id}
              className="task-attachment-item"
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
            >
              <div className="task-attachment-icon" onClick={() => handleOpen(att)}>
                {isImage ? (
                  <img
                    src={api.getAttachmentUrl(taskId, att.id, att.download_url)}
                    alt={att.file_name}
                    className="task-attachment-thumb"
                    loading="lazy"
                    onError={() => handleThumbError(att.id)}
                  />
                ) : (
                  <Icon size={18} />
                )}
              </div>
              <div className="task-attachment-info" onClick={() => handleOpen(att)}>
                <span className="task-attachment-name">{att.file_name}</span>
                <span className="task-attachment-meta">
                  {formatSize(att.file_size)}
                  {att.created_at && ` · ${formatDistanceToNow(parseISO(att.created_at), { addSuffix: true, locale: de })}`}
                </span>
              </div>
              {canDeleteAttachment(att) && (
                <button
                  className="task-attachment-delete"
                  onClick={() => handleDelete(att.id, att.file_name)}
                  title="Entfernen"
                >
                  <Trash2 size={14} />
                </button>
              )}
            </motion.div>
          );
        })}
      </AnimatePresence>

      {/* Upload Button — für Free als Pro-Sperre, Bestand bleibt sichtbar */}
      {canEdit && attachments.length < 10 && (
        canAttachments ? (
          <button
            className="task-attachment-upload"
            onClick={() => fileRef.current?.click()}
            disabled={uploading}
          >
            {uploading ? <Loader2 size={14} className="spin" /> : <Upload size={14} />}
            {uploading ? 'Wird hochgeladen...' : 'Datei anhängen'}
          </button>
        ) : (
          <button
            type="button"
            className="task-attachment-upload is-locked"
            onClick={() => setShowUpgrade(true)}
          >
            <span className="task-attachment-lock"><Paperclip size={13} /></span>
            <span className="task-attachment-locked-text">Dateien anhängen</span>
            <ProBadge />
            <span className="task-attachment-unlock">Freischalten</span>
          </button>
        )
      )}

      <AnimatePresence>
        {viewer && (
          <AttachmentViewer
            images={viewer.images}
            startIndex={viewer.startIndex}
            formatSize={formatSize}
            onClose={() => setViewer(null)}
          />
        )}
      </AnimatePresence>

      {showUpgrade && (
        <UpgradeModal feature="attachments" onClose={() => setShowUpgrade(false)} />
      )}

      <input
        ref={fileRef}
        type="file"
        onChange={handleFileSelect}
        accept="image/*,.pdf,.doc,.docx,.xls,.xlsx,.txt"
        style={{ display: 'none' }}
      />
    </div>
  );
}

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result;
      // Remove data:...;base64, prefix
      const base64 = result.split(',')[1];
      resolve(base64);
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}
