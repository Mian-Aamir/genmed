import { useMedicines } from '../services/medicineCatalog';
import { reviewLabels } from '../services/reviewLabels';
import { formatReviewDate } from '../services/reviewHelpers';

export default function ReviewSummary({ request }) {
  // Activity 6: medicine details come from GET /api/medicines.
  const { medicines } = useMedicines();
  const medicine = medicines.find(item => item.id === request.medicineId);
  const original = medicines.find(item => item.id === request.originalMedicineId);
  return <>
    <div className="review-heading"><span className="eyebrow">{request.reference}</span><span className={`badge status-${request.status}`}>{reviewLabels[request.status] || 'Unknown'}</span></div>
    <h3>{medicine?.brand || `Medicine #${request.medicineId}`}</h3>
    {medicine && <p>{medicine.formula} · {medicine.strength} · {medicine.form}</p>}
    {original && <p className="fine-print">Wants to take this instead of the prescribed <strong>{original.brand} {original.strength}</strong>.</p>}
    {/* SECURITY: the patient's note is user input, rendered as escaped React text. */}
    {request.patientNote && <div className="review-question"><span>Patient's question</span><p>{request.patientNote}</p></div>}
    <p className="fine-print">
      Requested {formatReviewDate(request.createdAt)}
      {request.reviewedAt && <><br />Decision recorded {formatReviewDate(request.reviewedAt)}</>}
    </p>
  </>;
}
