import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useTaskStore } from '../store/taskStore';
import { api } from '../utils/api';
import TaskDetailModal from '../components/TaskDetailModal';

export default function TaskDetailPage() {
  const { taskId } = useParams();
  const navigate = useNavigate();
  const tasks = useTaskStore((s) => s.tasks);
  const [task, setTask] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const numId = Number(taskId);
    const matches = (t) => t && (t.id === numId || String(t.id) === String(taskId));
    // Erst Home-Liste, dann gecachte Kalender-Ausschnitte: so ist die Aufgabe
    // (inkl. Ort) sofort da, auch wenn sie aus dem Kalender geoeffnet wurde.
    let cached = tasks.find(matches);
    if (!cached) {
      const ranges = useTaskStore.getState().rangeCache || {};
      for (const entry of Object.values(ranges)) {
        cached = (entry?.tasks || []).find(matches);
        if (cached) break;
      }
    }
    if (cached) {
      // Cache sofort anzeigen, aber im Hintergrund frische Daten holen
      // (is_group_member kann im Cache veraltet/undefined sein)
      setTask(cached);
      setLoading(false);
      api.getTask(taskId)
        .then((data) => {
          const fresh = data?.task || data;
          // Felder aus dem Cache (z. B. Ort, Abstimmung) nicht durch eine
          // schmalere Antwort verlieren.
          if (fresh && typeof fresh === 'object') setTask((prev) => ({ ...(prev || {}), ...fresh }));
        })
        .catch(() => {});
      return;
    }
    api.getTask(taskId)
      .then((data) => { setTask(data.task || data); setLoading(false); })
      .catch(() => setLoading(false));
  }, [taskId]);

  const handleBack = () => {
    if (window.history.length > 1) {
      navigate(-1);
    } else {
      navigate('/app');
    }
  };

  if (loading) {
    return (
      <div className="task-detail-page-loading">
        <div className="spinner" />
      </div>
    );
  }

  if (!task) {
    return (
      <div className="task-detail-page-notfound">
        <p>Aufgabe nicht gefunden.</p>
        <button onClick={handleBack}>Zurück</button>
      </div>
    );
  }

  return (
    <TaskDetailModal
      task={task}
      onClose={handleBack}
      onUpdated={(updated) => setTask((prev) => ({ ...prev, ...updated }))}
    />
  );
}
