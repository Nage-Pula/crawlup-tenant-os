import Hero from '../components/Hero.jsx';
import Bento from '../components/Bento.jsx';
import Roadmap from '../components/Roadmap.jsx';
import Showcase from '../components/Showcase.jsx';
import Calculator from '../components/Calculator.jsx';
import Pricing from '../components/Pricing.jsx';
import Portfolio from '../components/Portfolio.jsx';
import Company from '../components/Company.jsx';
import Faq from '../components/Faq.jsx';
import Contact from '../components/Contact.jsx';
import useReveal from '../lib/useReveal.js';

export default function HomePage({ onDemo }) {
  useReveal();
  return (
    <>
      <Hero onDemo={(s) => onDemo(s)} />
      <Bento />
      <Roadmap onProject={(s) => onDemo(s || 'custom')} />
      <Showcase />
      <Calculator />
      <Pricing onDemo={onDemo} />
      <Portfolio onProject={() => onDemo('custom')} />
      <Company />
      <Faq />
      <Contact />
    </>
  );
}
