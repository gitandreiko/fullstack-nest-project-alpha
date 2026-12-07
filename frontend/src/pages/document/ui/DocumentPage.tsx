import { FormEvent, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api } from '../../../shared/api';
import { Layout } from '../../../widgets/layout';

interface DocumentData {
	projectId: string;
	title: string;
	content: string;
}

interface Attachment {
	id: string;
	originalName: string;
	size: number;
	status: 'PENDING' | 'READY' | 'DELETING' | 'FAILED';
}

interface Capabilities {
	canUpdateDocument: boolean;
	canDeleteDocument: boolean;
	canManageFiles: boolean;
}

const mimeTypes = new Map([
	['.txt', 'text/plain'],
	['.md', 'text/markdown'],
	['.markdown', 'text/markdown'],
	['.pdf', 'application/pdf'],
	['.csv', 'text/csv'],
]);

function message(error: unknown) {
	return error instanceof Error ? error.message : 'Не удалось выполнить запрос';
}

function uploadFile(
	url: string,
	file: File,
	mimeType: string,
	onProgress: (progress: number) => void,
) {
	return new Promise<void>((resolve, reject) => {
		const request = new XMLHttpRequest();
		request.open('PUT', url);
		request.setRequestHeader('Content-Type', mimeType);
		request.upload.onprogress = (event) => {
			if (event.lengthComputable) onProgress(Math.round((event.loaded / event.total) * 100));
		};
		request.onload = () => {
			if (request.status >= 200 && request.status < 300) resolve();
			else reject(new Error(`Хранилище вернуло HTTP ${request.status}`));
		};
		request.onerror = () => reject(new Error('Не удалось отправить файл в хранилище'));
		request.onabort = () => reject(new Error('Загрузка отменена'));
		request.send(file);
	});
}

export function DocumentPage() {
	const { id } = useParams();
	return <Layout>{id && <DocumentDetails key={id} id={id} />}</Layout>;
}

function DocumentDetails({ id }: { id: string }) {
	const navigate = useNavigate();
	const path = `/documents/${id}`;
	const filesPath = `${path}/files`;
	const [doc, setDoc] = useState<DocumentData>();
	const [title, setTitle] = useState('');
	const [content, setContent] = useState('');
	const [error, setError] = useState('');
	const [docMessage, setDocMessage] = useState('');
	const [docBusy, setDocBusy] = useState(false);
	const [capabilities, setCapabilities] = useState<Capabilities>();
	const [files, setFiles] = useState<Attachment[]>();
	const [fileError, setFileError] = useState('');
	const [selected, setSelected] = useState<File>();
	const [fileBusy, setFileBusy] = useState(false);
	const [progress, setProgress] = useState<number>();

	useEffect(() => {
		const controller = new AbortController();
		const options = { signal: controller.signal };
		api(path, options)
			.then((data: DocumentData) => {
				setDoc(data);
				setTitle(data.title);
				setContent(data.content);
			})
			.catch((err) => {
				if (!controller.signal.aborted) setError(message(err));
			});

		Promise.all([api(filesPath, options), api(`${filesPath}/capabilities`, options)])
			.then(([list, allowed]: [Attachment[], Capabilities]) => {
				setFiles(list);
				setCapabilities(allowed);
			})
			.catch((err) => {
				if (!controller.signal.aborted) setFileError(message(err));
			});

		return () => controller.abort();
	}, [path, filesPath]);

	async function runFileAction(action: () => Promise<void>) {
		setFileError('');
		setFileBusy(true);
		try {
			await action();
		} catch (err) {
			setFileError(message(err));
		} finally {
			setFileBusy(false);
			setProgress(undefined);
		}
	}

	function submitUpload(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		const form = event.currentTarget;
		const file = selected;
		if (!file) return;
		void runFileAction(async () => {
			const name = file.name.normalize('NFKC').trim();
			const dot = name.lastIndexOf('.');
			const mimeType = dot > 0 ? mimeTypes.get(name.slice(dot).toLowerCase()) : undefined;
			if (!mimeType) throw new Error('Выбери файл TXT, Markdown, PDF или CSV');
			setProgress(0);
			const reservation: { file: Attachment; uploadUrl: string } = await api(
				`${filesPath}/upload-url`,
				{
					method: 'POST',
					body: JSON.stringify({ fileName: file.name, size: file.size, mimeType }),
				},
			);
			setFiles((current) => [reservation.file, ...(current ?? [])]);
			await uploadFile(reservation.uploadUrl, file, mimeType, setProgress);
			const ready: Attachment = await api(`${filesPath}/${reservation.file.id}/complete`, {
				method: 'POST',
			});
			setFiles((current) => current?.map((item) => (item.id === ready.id ? ready : item)));
			setSelected(undefined);
			form.reset();
		});
	}

	async function saveDocument() {
		setDocBusy(true);
		setDocMessage('');
		try {
			await api(path, { method: 'PATCH', body: JSON.stringify({ title, content }) });
			setDocMessage('Сохранено');
		} catch (err) {
			setDocMessage(message(err));
		} finally {
			setDocBusy(false);
		}
	}

	async function deleteDocument(projectId: string) {
		setDocBusy(true);
		setDocMessage('');
		try {
			await api(path, { method: 'DELETE' });
			navigate(`/projects/${projectId}`);
		} catch (err) {
			setDocMessage(message(err));
		} finally {
			setDocBusy(false);
		}
	}

	if (error)
		return (
			<p className="error" role="alert">
				{error}
			</p>
		);
	if (!doc) return <p>Загрузка...</p>;

	return (
		<>
			<Link to={`/projects/${doc.projectId}`}>← Проект</Link>
			<h1>{doc.title}</h1>
			<input
				aria-label="Заголовок"
				value={title}
				readOnly={!capabilities?.canUpdateDocument}
				onChange={(event) => setTitle(event.target.value)}
			/>
			<textarea
				aria-label="Содержание"
				value={content}
				readOnly={!capabilities?.canUpdateDocument}
				onChange={(event) => setContent(event.target.value)}
			/>
			{capabilities?.canUpdateDocument && (
				<button disabled={docBusy} onClick={saveDocument}>
					Сохранить
				</button>
			)}
			{capabilities?.canDeleteDocument && (
				<button
					disabled={docBusy || fileBusy}
					className="danger"
					onClick={() => deleteDocument(doc.projectId)}
				>
					Удалить документ
				</button>
			)}
			{docMessage && <p role="status">{docMessage}</p>}
			<section className="card attachments">
				<h2>Вложения</h2>
				{fileError && (
					<p className="error" role="alert">
						{fileError}
					</p>
				)}
				{!files && !fileError && <p>Загрузка вложений…</p>}
				{files?.length === 0 && <p>Вложений пока нет.</p>}
				{capabilities?.canManageFiles && (
					<form onSubmit={submitUpload}>
						<label htmlFor="attachment">Файл вложения</label>
						<input
							id="attachment"
							type="file"
							accept=".txt,.md,.markdown,.pdf,.csv"
							disabled={fileBusy}
							onChange={(event) => setSelected(event.target.files?.[0])}
						/>
						<button disabled={!selected || fileBusy || docBusy} type="submit">
							Загрузить
						</button>
						{progress !== undefined && (
							<progress aria-label="Загрузка файла" max={100} value={progress} />
						)}
					</form>
				)}
				{files && files.length > 0 && (
					<ul className="attachment-list">
						{files.map((file) => (
							<li className="attachment-row" key={file.id}>
								<div>
									<strong>{file.originalName}</strong>
									<small>
										{file.size.toLocaleString('ru-RU')} Б · {file.status}
									</small>
								</div>
								<div>
									{file.status === 'READY' && (
										<button
											disabled={fileBusy || docBusy}
											onClick={() =>
												runFileAction(async () => {
													const { downloadUrl }: { downloadUrl: string } = await api(
														`${filesPath}/${file.id}/download-url`,
													);
													const link = document.createElement('a');
													link.href = downloadUrl;
													link.referrerPolicy = 'no-referrer';
													link.click();
												})
											}
										>
											Скачать
										</button>
									)}
									{capabilities?.canManageFiles && (
										<button
											disabled={fileBusy || docBusy}
											className="danger"
											onClick={() =>
												runFileAction(async () => {
													await api(`${filesPath}/${file.id}`, { method: 'DELETE' });
													setFiles((current) => current?.filter((item) => item.id !== file.id));
												})
											}
										>
											Удалить
										</button>
									)}
								</div>
							</li>
						))}
					</ul>
				)}
			</section>
		</>
	);
}
