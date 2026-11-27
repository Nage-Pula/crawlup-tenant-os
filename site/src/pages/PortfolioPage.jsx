import Portfolio from '../components/Portfolio.jsx';

export default function PortfolioPage({ onDemo }) {
  return <Portfolio h1 onProject={() => onDemo('custom')} />;
}
